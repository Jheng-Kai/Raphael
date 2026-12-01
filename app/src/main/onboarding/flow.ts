export type StepId = "welcome" | "slime" | "tools" | "services" | "abilities";

export const STEPS: readonly StepId[] = ["welcome", "slime", "tools", "services", "abilities"];

export interface FlowState {
  step: StepId;
}

export type FlowEvent = { type: "NEXT" } | { type: "BACK" };

export const initialState = (): FlowState => ({ step: "welcome" });

export const isLast = (state: Pick<FlowState, "step">): boolean => state.step === STEPS[STEPS.length - 1];

export function reduce(state: FlowState, event: FlowEvent): FlowState {
  const at = STEPS.indexOf(state.step);
  const step = STEPS[event.type === "NEXT" ? at + 1 : at - 1];
  return step ? { ...state, step } : state;
}

export function segments(state: Pick<FlowState, "step">): { total: number; current: number } {
  return { total: STEPS.length - 1, current: STEPS.indexOf(state.step) - 1 };
}
