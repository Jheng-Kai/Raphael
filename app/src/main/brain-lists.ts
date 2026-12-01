import type { CliBrain, ModelCatalog } from "./types";

let clis: CliBrain[] = [];
let catalog: ModelCatalog | null = null;

export const knownClis = (): CliBrain[] => clis;
export const knownCatalog = (): ModelCatalog | null => catalog;
export function rememberClis(next: CliBrain[]): void { clis = next; }
export function rememberCatalog(next: ModelCatalog): void { catalog = next; }
