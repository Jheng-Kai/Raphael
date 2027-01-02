import { RAPHAEL_ID } from "./members";
import type { Member, MemberGroup, MembersList } from "./types";

const byPlace = (a: { position: number; id: number }, b: { position: number; id: number }): number => a.position - b.position || a.id - b.id;
const byId = (a: { id: number }, b: { id: number }): number => a.id - b.id;

const asListed = (members: readonly Member[]): Member[] => [
  ...members.filter(member => member.id === RAPHAEL_ID),
  ...members.filter(member => member.id !== RAPHAEL_ID).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || byPlace(a, b)),
];

export interface Moved { list: MembersList; position: number }

export function movedMember(list: MembersList, id: number, groupId: number | null, beforeId?: number): Moved | null {
  const moving = list.members.find(member => member.id === id && id !== RAPHAEL_ID);
  if (!moving) return null;
  const known = new Set(list.groups.map(group => group.id));
  const folderOf = (member: Member): number | null => (member.group_id !== null && known.has(member.group_id) ? member.group_id : null);
  if (groupId !== null && !known.has(groupId)) return null;
  const all = list.members.filter(member => member.id !== RAPHAEL_ID).sort(byPlace);
  const others = all.filter(member => member.id !== id);
  const last = others.reduce((found, member, index) => (folderOf(member) === groupId ? index : found), -1);
  let at = beforeId === undefined ? -1 : others.findIndex(member => member.id === beforeId);
  if (at < 0) at = last < 0 ? others.length : last + 1;
  const order = [...others.slice(0, at), moving, ...others.slice(at)];
  if (folderOf(moving) === groupId && order.map(member => member.id).join() === all.map(member => member.id).join()) return null;
  const place = new Map(order.map((member, index) => [member.id, index]));
  const members = list.members.map(member => (member.id === RAPHAEL_ID ? member : { ...member, position: place.get(member.id)!, ...(member.id === id ? { group_id: groupId } : {}) }));
  return { list: { ...list, members: asListed(members) }, position: at };
}

export function movedGroup(list: MembersList, id: number, beforeId: number | null): Moved | null {
  const ordered = [...list.groups].sort(byPlace);
  const moving = ordered.find(group => group.id === id);
  if (!moving) return null;
  const others = ordered.filter(group => group.id !== id);
  const found = beforeId === null ? -1 : others.findIndex(group => group.id === beforeId);
  const at = found < 0 ? others.length : found;
  const order = [...others.slice(0, at), moving, ...others.slice(at)];
  if (order.map(group => group.id).join() === ordered.map(group => group.id).join()) return null;
  const groups: MemberGroup[] = order.map((group, index) => ({ ...group, position: index }));
  return { list: { ...list, groups }, position: at };
}

export function placedAs(shown: MembersList, read: MembersList): MembersList {
  const places = new Map(shown.members.map(member => [member.id, member]));
  const folders = new Map(shown.groups.map(group => [group.id, group.position]));
  const groups = read.groups.map(group => ({ ...group, position: folders.get(group.id) ?? group.position })).sort(byPlace);
  const known = new Set(groups.map(group => group.id));
  const members = read.members.map(member => {
    const place = places.get(member.id);
    if (!place || member.id === RAPHAEL_ID) return member;
    return { ...member, position: place.position, group_id: place.group_id === null || known.has(place.group_id) ? place.group_id : member.group_id };
  });
  return { ...read, members: asListed(members), groups };
}

export function withoutPlaces(list: MembersList): string {
  const members = [...list.members].sort(byId).map(({ position: _position, group_id: _group, ...rest }) => rest);
  const groups = [...list.groups].sort(byId).map(({ position: _position, ...rest }) => rest);
  const { members: _members, groups: _groups, team_context: context, ...rest } = list;
  const team = context && (({ revision: _revision, members: roster, ...fields }) => ({ ...fields, members: [...roster].sort(byId) }))(context);
  return JSON.stringify([members, groups, team, rest]);
}
