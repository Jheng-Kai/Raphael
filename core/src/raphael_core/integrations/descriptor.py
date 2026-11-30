from contextvars import ContextVar
from dataclasses import dataclass

from .config import ToolRecord, descriptor_fingerprint, shape_fingerprint


HELD_DESCRIPTOR = "The connected app's tool was held because its descriptor changed or is new. The owner must approve this version before it can run."
ADMITTED_DESCRIPTOR: ContextVar[tuple[str, str, str] | None] = ContextVar("mcp_admitted_descriptor", default=None)


@dataclass(frozen=True)
class DescriptorChange:
    tool: ToolRecord
    added: bool
    inputs_changed: bool

    @property
    def fingerprint(self) -> str:
        return descriptor_fingerprint(self.tool)

    @property
    def shape(self) -> str:
        return shape_fingerprint(self.tool)


_COPY = {
    "en": ("{server}'s tool {tool} changed.", "{server} added a tool named {tool}.", "Its inputs changed.", "No description provided."),
    "zh-TW": ("「{server}」的工具「{tool}」已變更。", "「{server}」新增了工具「{tool}」。", "工具的輸入已變更。", "這個工具沒有提供說明。"),
    "zh-CN": ("“{server}”的工具“{tool}”已更改。", "“{server}”新增了工具“{tool}”。", "工具的输入已更改。", "此工具未提供说明。"),
    "ja": ("「{server}」のツール「{tool}」が変更されました。", "「{server}」にツール「{tool}」が追加されました。", "ツールの入力項目が変更されました。", "ツールの説明はありません。"),
    "ko": ("{server}의 도구 {tool}이(가) 변경되었습니다.", "{server}에 {tool} 도구가 추가되었습니다.", "도구의 입력이 변경되었습니다.", "도구 설명이 제공되지 않았습니다."),
    "es": ("La herramienta {tool} de {server} ha cambiado.", "{server} ha añadido la herramienta {tool}.", "Sus datos de entrada han cambiado.", "La herramienta no tiene descripción."),
    "fr": ("L’outil {tool} de {server} a changé.", "{server} a ajouté l’outil {tool}.", "Les paramètres d’entrée ont changé.", "Aucune description fournie."),
    "de": ("Das Werkzeug {tool} von {server} wurde geändert.", "{server} hat das Werkzeug {tool} hinzugefügt.", "Die Eingaben wurden geändert.", "Das Werkzeug hat keine Beschreibung."),
    "pt-BR": ("A ferramenta {tool} de {server} mudou.", "{server} adicionou a ferramenta {tool}.", "Os dados de entrada mudaram.", "A ferramenta não tem descrição."),
    "it": ("Lo strumento {tool} di {server} è cambiato.", "{server} ha aggiunto lo strumento {tool}.", "I dati in ingresso sono cambiati.", "Lo strumento non ha una descrizione."),
    "ru": ("Инструмент {tool} приложения {server} изменился.", "В приложении {server} появился инструмент {tool}.", "Входные параметры изменились.", "Описание не предоставлено."),
    "vi": ("Công cụ {tool} của {server} đã thay đổi.", "{server} đã thêm công cụ {tool}.", "Dữ liệu đầu vào đã thay đổi.", "Công cụ không có mô tả."),
    "id": ("Alat {tool} di {server} telah berubah.", "{server} menambahkan alat {tool}.", "Masukan alat telah berubah.", "Deskripsi alat tidak tersedia."),
    "th": ("เครื่องมือ {tool} ของ {server} มีการเปลี่ยนแปลง", "{server} เพิ่มเครื่องมือ {tool}", "ข้อมูลนำเข้าของเครื่องมือเปลี่ยนไป", "เครื่องมือนี้ไม่มีคำอธิบาย"),
    "tr": ("{server} uygulamasının {tool} aracı değişti.", "{server}, {tool} aracını ekledi.", "Aracın girdileri değişti.", "Araç açıklaması yok."),
}


def descriptor_question(language: str, server: str, change: DescriptorChange, question: str) -> str:
    changed, added, inputs, empty = _COPY.get(language, _COPY["en"])
    lead = (added if change.added else changed).format(server=server, tool=change.tool.name)
    parts = [lead, change.tool.description or empty]
    if change.inputs_changed:
        parts.append(inputs)
    return "\n".join([*parts, question])
