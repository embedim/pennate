/* ============================================================
   Worker: the CGW compiler as WebAssembly (toocan_cgw_rcc).
   Served from public/, so it is not processed by Vite.
   No Pyodide and no Python: the module carries the VM tables
   (core) inside itself; only the target JSON (pins) is fetched.
   ============================================================ */

const BASE = new URL("./", self.location.href).href;
/** The board of the compiler (must match DEFAULT_TARGET in src/lib/targets.js). */
const TARGET = "stm32g0";

let readyPromise = null;
let cgw = null;

const post = (msg) => self.postMessage(msg);
const status = (text) => post({ type: "status", text });

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
function toHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += HEX[bytes[i]];
  return out;
}

/** A compiler answer: compile errors are diagnostics (JSON text), the rest is a plain message. */
function problemsOf(e) {
  const text = String((e && e.message) || e);
  try {
    const list = JSON.parse(text);
    if (Array.isArray(list)) {
      return list.map((d) => ({
        severity: d.severity === "warning" ? "warning" : "error",
        line: d.line > 0 ? d.line : null,
        column: d.column > 0 ? d.column : null,
        message: String(d.message ?? "compile error"),
      }));
    }
  } catch {
    /* not diagnostics: a plain message (target, wasm) */
  }
  return [{ severity: "error", line: null, column: null, message: text }];
}

async function init() {
  if (readyPromise) return readyPromise;

  readyPromise = (async () => {
    status("Loading the compiler…");
    const mod = await import(/* @vite-ignore */ BASE + "wasm/compiler/cgw_wasm.js");
    await mod.default(BASE + "wasm/compiler/cgw_wasm_bg.wasm");

    const res = await fetch(BASE + "targets/" + TARGET + ".json", { cache: "no-store" });
    if (!res.ok) throw new Error(`cannot load the target ${TARGET}: ${res.status}`);
    const target = await res.text();

    cgw = new mod.Cgw();
    cgw.configure(target);
    const info = JSON.parse(cgw.info());
    post({
      type: "ready",
      engine: "rcc",
      version: info.version,
      core_hash: info.core_hash,
      core_schema: info.core_schema,
      image_version: info.image_version,
      target: info.target,
    });
    return cgw;
  })().catch((e) => {
    readyPromise = null;
    post({ type: "init-error", message: String((e && e.message) || e) });
    throw e;
  });

  return readyPromise;
}

async function compile(msg) {
  try {
    await init();
  } catch {
    post({ type: "result", id: msg.id, ok: false, problems: problemsOf(new Error("the compiler is not ready")) });
    return;
  }

  try {
    const includes = msg.includes && typeof msg.includes === "object" ? msg.includes : {};
    const out = cgw.compile(
      String(msg.source ?? ""),
      msg.noLog ? "none" : "",
      JSON.stringify(includes),
      String(msg.name || "")
    );

    const image = out.image;
    let warnings = [];
    try {
      warnings = JSON.parse(out.warnings || "[]");
    } catch {
      warnings = [];
    }
    const hex = toHex(image);
    const size = image.length;
    const summary = out.summaryText;
    const summaryJson = out.summary;
    out.free();

    post({
      type: "result",
      id: msg.id,
      ok: true,
      size,
      hex,
      summary,
      summaryJson,
      warnings,
    });
  } catch (e) {
    post({ type: "result", id: msg.id, ok: false, problems: problemsOf(e) });
  }
}

self.onmessage = (ev) => {
  const msg = ev.data || {};
  if (msg.type === "init") {
    init().catch(() => {});
    return;
  }
  if (msg.type === "compile") {
    compile(msg);
  }
};

// start loading without waiting for the first message
init().catch(() => {});
