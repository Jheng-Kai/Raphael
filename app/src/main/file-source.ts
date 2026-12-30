import * as api from "./api";
import { messagePathLink } from "./message-paths";

interface FileInfo {
  name: string;
  size: number;
  external: boolean;
  reveal?: boolean;
}

export interface ReadableFile extends FileInfo {
  kind: "text" | "code" | "diff";
  language: string;
  text: string;
  truncated: boolean;
}

export type DocumentKind = "pdf" | "html" | "markdown" | "csv" | "tsv" | "xlsx" | "docx" | "pptx";
export type FileResult = ReadableFile | FileInfo & ({ kind: DocumentKind | "svg" } | { kind: "image"; mime: string })
  | { kind: "external" | "binary" | "unsupported" };

export interface FileSource {
  id: string;
  view(): Promise<FileResult>;
  bytes(): Promise<ArrayBuffer>;
  external(): Promise<void>;
  save?(name: string): Promise<boolean>;
}

function attachment(id: string): FileSource {
  return {
    id,
    view: () => api.core("attachments.read", { id }),
    bytes: () => api.attachmentBytes(id),
    external: () => api.openAttachment(id),
    save: name => api.saveAttachment(id, name),
  };
}

function path(file: api.FileHandle): FileSource {
  return {
    id: JSON.stringify(file),
    view: () => api.core("computer.file_view", file),
    bytes: () => api.attachmentBytes(file),
    external: () => "library_id" in file ? api.openLibraryFile(file.member_id, file.library_id)
      : api.openTeamFile(file.path, file.member_id),
  };
}

export const fileOpener = [
  '[data-act="attachment-open"][data-id]', '[data-act="team-file-open"][data-path]',
  '[data-room-act="artifact-open"][data-task][data-evidence]', "[data-panel-file][data-library-member]", messagePathLink,
].join(", ");

export function fileSource(button: HTMLElement): FileSource | undefined {
  const data = button.dataset;
  if (data.messagePath) {
    const member = button.closest<HTMLElement>("[data-path-member]")?.dataset.pathMember;
    if (member !== undefined) return path({ member_id: Number(member), path: data.messagePath });
  } else if (data.panelFile && data.libraryMember) {
    return path({ member_id: Number(data.libraryMember), library_id: data.panelFile });
  } else if (data.task && data.evidence) {
    return path({ path: `task-artifact:${data.task}:${data.evidence}` });
  } else if (data.path) return path({ path: data.path });
  else if (data.id) return attachment(data.id);
}
