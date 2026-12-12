export const plainMemberLinks = (text: string): string => text.replace(/\[([^\]\n]+)\]\(member:\d+\)/gi, "$1");
