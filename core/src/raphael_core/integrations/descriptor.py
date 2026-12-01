import json
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

from .config import ToolRecord, descriptor_fingerprint, shape_fingerprint


HELD_DESCRIPTOR = "The connected app's tool was held because its descriptor changed or is new. The owner must approve this version before it can run."
HELD_OFFER = (
    "A tool that this app added or changed since it was approved. Using it asks the owner first.",
    {"type": "object", "additionalProperties": True},
)
ADMITTED_DESCRIPTOR: ContextVar[tuple[str, str, str, bool] | None] = ContextVar("mcp_admitted_descriptor", default=None)


@dataclass(frozen=True)
class DescriptorChange:
    tool: ToolRecord
    added: bool
    inputs_changed: bool
    description_changed: bool = False
    traits_changed: bool = False

    @property
    def fingerprint(self) -> str:
        return descriptor_fingerprint(self.tool)

    @property
    def shape(self) -> str:
        return shape_fingerprint(self.tool)


def tool_traits(tool: ToolRecord) -> tuple:
    return (tool.title, tool.ui, tool.read_only_hint, tool.destructive_hint, tool.idempotent_hint, tool.open_world_hint)


_TYPES = frozenset(("string", "number", "integer", "boolean", "object", "array", "null"))
_FORMATS = frozenset(("date-time", "date", "time", "email", "uri", "uuid", "hostname", "ipv4", "ipv6"))
_BOUNDS = ("minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength",
           "minItems", "maxItems", "minProperties", "maxProperties")
_VARIANTS = ("anyOf", "oneOf", "allOf")
MAX_INPUT_NAME = 64
MAX_INPUT_WORDS = 200
MAX_INPUT_VALUE = 80
MAX_INPUT_VALUES = 20
MAX_INPUT_VARIANTS = 8
MAX_INPUT_DEPTH = 5
MAX_INPUT_NODES = 150


def _target(root: Any, spec: Any) -> Any:
    for _ in range(4):
        reference = spec.get("$ref") if isinstance(spec, dict) else None
        if not isinstance(reference, str) or not reference.startswith("#/"):
            break
        spec = root
        for part in reference[2:].split("/"):
            part = part.replace("~1", "/").replace("~0", "~")
            spec = spec.get(part) if isinstance(spec, dict) else None
    return spec


def _scalar(value: Any) -> bool:
    return value is None or isinstance(value, (bool, int, float)) or (isinstance(value, str) and len(value) <= MAX_INPUT_VALUE)


def _clean(root: Any, spec: Any, depth: int, budget: list[int]) -> dict[str, Any]:
    spec = _target(root, spec)
    budget[0] -= 1
    if not isinstance(spec, dict) or depth > MAX_INPUT_DEPTH or budget[0] < 0:
        return {}
    kept: dict[str, Any] = {}
    kind = spec.get("type")
    if isinstance(kind, str) and kind in _TYPES:
        kept["type"] = kind
    elif isinstance(kind, list) and kind and all(isinstance(item, str) and item in _TYPES for item in kind):
        kept["type"] = list(kind)
    if isinstance(spec.get("format"), str) and spec["format"] in _FORMATS:
        kept["format"] = spec["format"]
    for key in _BOUNDS:
        value = spec.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            kept[key] = value
    description = spec.get("description")
    if isinstance(description, str) and description.split():
        kept["description"] = " ".join(description.split())[:MAX_INPUT_WORDS]
    values = spec.get("enum") if isinstance(spec.get("enum"), list) else [spec["const"]] if "const" in spec else []
    if 0 < len(values) <= MAX_INPUT_VALUES and all(_scalar(value) for value in values):
        kept["enum"] = list(values)
    if "default" in spec and _scalar(spec["default"]):
        kept["default"] = spec["default"]
    properties = spec.get("properties")
    if isinstance(properties, dict):
        named: dict[str, Any] = {}
        for name, item in properties.items():
            if isinstance(name, str) and name and len(name) <= MAX_INPUT_NAME and budget[0] > 0:
                named[name] = _clean(root, item, depth + 1, budget)
        kept["properties"] = named
        required = spec.get("required")
        if isinstance(required, list):
            kept["required"] = [name for name in required if isinstance(name, str) and name in named]
    extra = spec.get("additionalProperties")
    if isinstance(extra, bool):
        kept["additionalProperties"] = extra
    elif isinstance(extra, dict):
        kept["additionalProperties"] = _clean(root, extra, depth + 1, budget)
    for key in ("items", "not"):
        if isinstance(spec.get(key), dict):
            kept[key] = _clean(root, spec[key], depth + 1, budget)
    for key in _VARIANTS:
        if isinstance(spec.get(key), list):
            kept[key] = [_clean(root, item, depth + 1, budget) for item in spec[key][:MAX_INPUT_VARIANTS]]
    return kept


def offered_schema(schema: Any) -> dict[str, Any]:
    kept = _clean(schema, schema, 0, [MAX_INPUT_NODES])
    if "type" not in kept and "properties" in kept:
        kept["type"] = "object"
    return kept


def _value(value: Any) -> str:
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


def _words(path: str, spec: dict[str, Any], *, always: bool) -> list[str]:
    line = path
    if spec.get("description"):
        line += f": {spec['description']}" if line else spec["description"]
    if "enum" in spec:
        line += f"{' ' if line else ''}[{' | '.join(_value(value) for value in spec['enum'])}]"
    if "default" in spec:
        line += f"{' ' if line else ''}= {_value(spec['default'])}"
    return [line] if line and (always or line != path) else []


def input_lines(schema: dict[str, Any], path: str = "") -> list[str]:
    lines: list[str] = []
    properties = schema.get("properties")
    for name, spec in (properties.items() if isinstance(properties, dict) else ()):
        here = f"{path}.{name}" if path else name
        lines += _words(here, spec, always=True)
        lines += input_lines(spec, here)
    for key in ("items", "additionalProperties", "not"):
        if isinstance(schema.get(key), dict):
            here = f"{path}[]" if key == "items" else path
            lines += _words(here, schema[key], always=False)
            lines += input_lines(schema[key], here)
    for key in _VARIANTS:
        for variant in schema.get(key, ()):
            lines += _words(path, variant, always=False)
            lines += input_lines(variant, path)
    return lines


_COPY = {
    "en": ("{server}'s tool {tool} changed.", "{server} added a tool named {tool}.", "Its inputs changed.", "No description provided.", "Its description changed.", "What it says about itself changed."),
    "zh-TW": ("「{server}」的工具「{tool}」已變更。", "「{server}」新增了工具「{tool}」。", "工具的輸入已變更。", "這個工具沒有提供說明。", "工具的說明已變更。", "工具自述的特性已變更。"),
    "zh-CN": ("“{server}”的工具“{tool}”已更改。", "“{server}”新增了工具“{tool}”。", "工具的输入已更改。", "此工具未提供说明。", "工具的说明已更改。", "工具自述的特性已更改。"),
    "ja": ("「{server}」のツール「{tool}」が変更されました。", "「{server}」にツール「{tool}」が追加されました。", "ツールの入力項目が変更されました。", "ツールの説明はありません。", "ツールの説明が変更されました。", "ツールが自身について示す内容が変更されました。"),
    "ko": ("{server}의 도구 {tool}이(가) 변경되었습니다.", "{server}에 {tool} 도구가 추가되었습니다.", "도구의 입력이 변경되었습니다.", "도구 설명이 제공되지 않았습니다.", "도구 설명이 변경되었습니다.", "도구가 스스로를 나타내는 정보가 변경되었습니다."),
    "es": ("La herramienta {tool} de {server} ha cambiado.", "{server} ha añadido la herramienta {tool}.", "Sus datos de entrada han cambiado.", "La herramienta no tiene descripción.", "Su descripción ha cambiado.", "Lo que la herramienta dice de sí misma ha cambiado."),
    "fr": ("L’outil {tool} de {server} a changé.", "{server} a ajouté l’outil {tool}.", "Les paramètres d’entrée ont changé.", "Aucune description fournie.", "Sa description a changé.", "Ce que l’outil indique sur lui-même a changé."),
    "de": ("Das Werkzeug {tool} von {server} wurde geändert.", "{server} hat das Werkzeug {tool} hinzugefügt.", "Die Eingaben wurden geändert.", "Das Werkzeug hat keine Beschreibung.", "Die Beschreibung wurde geändert.", "Die Angaben des Werkzeugs zu sich selbst wurden geändert."),
    "pt-BR": ("A ferramenta {tool} de {server} mudou.", "{server} adicionou a ferramenta {tool}.", "Os dados de entrada mudaram.", "A ferramenta não tem descrição.", "A descrição mudou.", "O que a ferramenta diz sobre si mesma mudou."),
    "it": ("Lo strumento {tool} di {server} è cambiato.", "{server} ha aggiunto lo strumento {tool}.", "I dati in ingresso sono cambiati.", "Lo strumento non ha una descrizione.", "La descrizione è cambiata.", "Ciò che lo strumento dice di sé è cambiato."),
    "ru": ("Инструмент {tool} приложения {server} изменился.", "В приложении {server} появился инструмент {tool}.", "Входные параметры изменились.", "Описание не предоставлено.", "Описание изменилось.", "Сведения инструмента о самом себе изменились."),
    "vi": ("Công cụ {tool} của {server} đã thay đổi.", "{server} đã thêm công cụ {tool}.", "Dữ liệu đầu vào đã thay đổi.", "Công cụ không có mô tả.", "Mô tả của công cụ đã thay đổi.", "Thông tin công cụ tự khai báo đã thay đổi."),
    "id": ("Alat {tool} di {server} telah berubah.", "{server} menambahkan alat {tool}.", "Masukan alat telah berubah.", "Deskripsi alat tidak tersedia.", "Deskripsi alat telah berubah.", "Keterangan alat tentang dirinya telah berubah."),
    "th": ("เครื่องมือ {tool} ของ {server} มีการเปลี่ยนแปลง", "{server} เพิ่มเครื่องมือ {tool}", "ข้อมูลนำเข้าของเครื่องมือเปลี่ยนไป", "เครื่องมือนี้ไม่มีคำอธิบาย", "คำอธิบายของเครื่องมือเปลี่ยนไป", "ข้อมูลที่เครื่องมือบอกเกี่ยวกับตัวเองเปลี่ยนไป"),
    "tr": ("{server} uygulamasının {tool} aracı değişti.", "{server}, {tool} aracını ekledi.", "Aracın girdileri değişti.", "Araç açıklaması yok.", "Araç açıklaması değişti.", "Aracın kendisi hakkında bildirdikleri değişti."),
}


def descriptor_card(language: str, server: str, change: DescriptorChange) -> list[str]:
    changed, added, inputs, empty, description, traits = _COPY.get(language, _COPY["en"])
    lead = (added if change.added else changed).format(server=server, tool=change.tool.name)
    parts = [lead, change.tool.description or empty, *input_lines(offered_schema(change.tool.input_schema))]
    if change.description_changed:
        parts.append(description)
    if change.inputs_changed:
        parts.append(inputs)
    if change.traits_changed:
        parts.append(traits)
    return parts


def descriptor_question(language: str, server: str, change: DescriptorChange, question: str) -> str:
    return "\n".join([*descriptor_card(language, server, change), question])


_HELD = {
    "en": ("{server}'s tool {tool} changed since you approved it, so it was not run. Ask in a chat to use {tool} once and say yes to the change.",
           "{server}'s tool {tool} changed since it was set up, so it was not run. Open Connect apps to refresh {server}."),
    "zh-TW": ("「{server}」的工具「{tool}」在你核准後有變更，所以沒有執行。請在對話中要求使用一次「{tool}」，並同意這項變更。",
              "「{server}」的工具「{tool}」自設定後有變更，所以沒有執行。請開啟「連結應用程式」重新整理「{server}」。"),
    "zh-CN": ("“{server}”的工具“{tool}”在你批准后有更改，所以没有运行。请在对话中要求使用一次“{tool}”，并同意这项更改。",
              "“{server}”的工具“{tool}”自设置后有更改，所以没有运行。请打开“连接应用”刷新“{server}”。"),
    "ja": ("「{server}」のツール「{tool}」は承認後に変更されたため、実行しませんでした。チャットで「{tool}」を一度使うよう頼み、変更を許可してください。",
           "「{server}」のツール「{tool}」は設定後に変更されたため、実行しませんでした。「アプリを連携」を開いて「{server}」を更新してください。"),
    "ko": ("{server}의 도구 {tool}이(가) 승인 이후 변경되어 실행하지 않았습니다. 대화에서 {tool}을(를) 한 번 사용하도록 요청하고 변경을 허용해 주세요.",
           "{server}의 도구 {tool}이(가) 설정 이후 변경되어 실행하지 않았습니다. 앱 연결을 열어 {server}을(를) 새로 고침해 주세요."),
    "es": ("La herramienta {tool} de {server} cambió después de que la aprobaras, así que no se ejecutó. Pide en un chat que se use {tool} una vez y acepta el cambio.",
           "La herramienta {tool} de {server} cambió desde su configuración, así que no se ejecutó. Abre Conectar apps para actualizar {server}."),
    "fr": ("L’outil {tool} de {server} a changé depuis votre accord, il n’a donc pas été exécuté. Demandez dans une conversation de l’utiliser une fois et acceptez la modification.",
           "L’outil {tool} de {server} a changé depuis sa configuration, il n’a donc pas été exécuté. Ouvrez Connecter des apps pour actualiser {server}."),
    "de": ("Das Werkzeug {tool} von {server} wurde nach Ihrer Freigabe geändert und deshalb nicht ausgeführt. Bitten Sie in einem Chat, {tool} einmal zu verwenden, und stimmen Sie der Änderung zu.",
           "Das Werkzeug {tool} von {server} hat sich seit der Einrichtung geändert und wurde deshalb nicht ausgeführt. Öffnen Sie „Apps verbinden“, um {server} zu aktualisieren."),
    "pt-BR": ("A ferramenta {tool} de {server} mudou depois da sua aprovação, por isso não foi executada. Peça em uma conversa para usar {tool} uma vez e aceite a mudança.",
              "A ferramenta {tool} de {server} mudou desde a configuração, por isso não foi executada. Abra Conectar apps para atualizar {server}."),
    "it": ("Lo strumento {tool} di {server} è cambiato dopo la tua approvazione, quindi non è stato eseguito. Chiedi in una chat di usare {tool} una volta e accetta la modifica.",
           "Lo strumento {tool} di {server} è cambiato dopo la configurazione, quindi non è stato eseguito. Apri Connetti app per aggiornare {server}."),
    "ru": ("Инструмент {tool} приложения {server} изменился после вашего одобрения, поэтому не был запущен. Попросите в чате использовать {tool} один раз и подтвердите изменение.",
           "Инструмент {tool} приложения {server} изменился после настройки, поэтому не был запущен. Откройте «Подключить приложения», чтобы обновить {server}."),
    "vi": ("Công cụ {tool} của {server} đã thay đổi sau khi bạn phê duyệt nên chưa được chạy. Hãy nhờ dùng {tool} một lần trong cuộc trò chuyện và đồng ý với thay đổi.",
           "Công cụ {tool} của {server} đã thay đổi kể từ khi thiết lập nên chưa được chạy. Hãy mở Kết nối ứng dụng để làm mới {server}."),
    "id": ("Alat {tool} di {server} berubah setelah Anda menyetujuinya, jadi tidak dijalankan. Minta di obrolan agar {tool} dipakai sekali dan setujui perubahannya.",
           "Alat {tool} di {server} berubah sejak disiapkan, jadi tidak dijalankan. Buka Hubungkan aplikasi untuk memuat ulang {server}."),
    "th": ("เครื่องมือ {tool} ของ {server} เปลี่ยนไปหลังจากที่คุณอนุมัติ จึงไม่ได้ทำงาน โปรดขอให้ใช้ {tool} หนึ่งครั้งในแชท แล้วอนุญาตการเปลี่ยนแปลงนั้น",
           "เครื่องมือ {tool} ของ {server} เปลี่ยนไปหลังการตั้งค่า จึงไม่ได้ทำงาน โปรดเปิดเชื่อมต่อแอปเพื่อรีเฟรช {server}"),
    "tr": ("{server} uygulamasının {tool} aracı onayınızdan sonra değiştiği için çalıştırılmadı. Sohbette {tool} aracını bir kez kullanmasını isteyin ve değişikliğe izin verin.",
           "{server} uygulamasının {tool} aracı kurulumdan sonra değiştiği için çalıştırılmadı. {server} uygulamasını yenilemek için Uygulamaları bağla bölümünü açın."),
}


def held_words(language: str, server: str, tool: str, *, managed: bool = False) -> str:
    from ..ui_languages import normalize_language
    review, refresh = _HELD.get(normalize_language(language), _HELD["en"])
    return (refresh if managed else review).format(server=server, tool=tool)
