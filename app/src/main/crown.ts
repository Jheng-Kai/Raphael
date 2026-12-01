let crowned: number | null = null;

export const crownedId = (): number | null => crowned;

export function crownPrimary(list: { members: readonly { id: number }[]; team_context?: { primary_id?: number | null } | null }): void {
  const id = list.team_context?.primary_id;
  crowned = typeof id === "number" && id > 0 && list.members.some((member) => member.id === id) ? id : null;
}
