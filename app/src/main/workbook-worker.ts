import init from "@ironcalc/wasm";
import wasm from "@ironcalc/wasm/wasm_bg.wasm?url";
import type { WorkbookInput } from "./file-formulas";
import { calculate } from "./workbook-calculate";

self.onmessage = async (event: MessageEvent<WorkbookInput>) => {
  try {
    await init({ module_or_path: wasm });
    self.postMessage(calculate(event.data));
  } catch {
    self.postMessage([]);
  }
};
