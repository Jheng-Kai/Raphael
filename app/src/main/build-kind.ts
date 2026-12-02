export const testBuild = (): boolean => import.meta.env.TAURI_ENV_DEBUG === "true";
