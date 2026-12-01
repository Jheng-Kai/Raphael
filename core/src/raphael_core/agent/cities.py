import re
import unicodedata

_ALIASES = {
    "台北, 臺北, 台北市, 臺北市, 台北市區": "Taipei",
    "新北, 新北市": "New Taipei",
    "桃園, 桃園市, 桃园": "Taoyuan",
    "台中, 臺中, 台中市, 臺中市": "Taichung",
    "台南, 臺南, 台南市, 臺南市": "Tainan",
    "高雄, 高雄市": "Kaohsiung",
    "基隆, 基隆市": "Keelung",
    "新竹, 新竹市": "Hsinchu",
    "嘉義, 嘉义, 嘉義市": "Chiayi",
    "花蓮, 花莲, 花蓮市": "Hualien",
    "宜蘭, 宜兰": "Yilan",
    "台東, 臺東, 台东": "Taitung",
    "東京, 東京都, 东京, とうきょう, トウキョウ": "Tokyo",
    "大阪, 大阪市, おおさか, オオサカ": "Osaka",
    "京都, 京都市, きょうと, キョウト": "Kyoto",
    "橫濱, 横浜, 横浜市, 横滨, よこはま, ヨコハマ": "Yokohama",
    "名古屋, 名古屋市, なごや, ナゴヤ": "Nagoya",
    "札幌, 札幌市, さっぽろ, サッポロ": "Sapporo",
    "福岡, 福岡市, ふくおか, フクオカ": "Fukuoka",
    "神戶, 神戸, 神戸市, こうべ, コウベ": "Kobe",
    "仙台, 仙台市, せんだい, センダイ": "Sendai",
    "廣島, 広島, 广岛, ひろしま, ヒロシマ": "Hiroshima",
    "奈良, 奈良市, なら, ナラ": "Nara",
    "那霸, 那覇, 那覇市, なは, ナハ": "Naha",
    "首爾, 首尔, 서울, ソウル": "Seoul",
    "北京, 北京市, ペキン": "Beijing",
    "上海, 上海市, シャンハイ": "Shanghai",
    "香港, ホンコン": "Hong Kong",
    "澳門, 澳门, マカオ": "Macau",
    "新加坡, シンガポール": "Singapore",
    "曼谷, バンコク": "Bangkok",
    "吉隆坡, クアラルンプール": "Kuala Lumpur",
    "河內, 河内, ハノイ": "Hanoi",
    "胡志明市, ホーチミン": "Ho Chi Minh City",
    "馬尼拉, 马尼拉, マニラ": "Manila",
    "雅加達, 雅加达, ジャカルタ": "Jakarta",
    "杜拜, 迪拜, ドバイ": "Dubai",
    "紐約, 纽约, ニューヨーク": "New York",
    "倫敦, 伦敦, ロンドン": "London",
    "巴黎, パリ": "Paris",
    "洛杉磯, 洛杉矶, ロサンゼルス": "Los Angeles",
    "舊金山, 旧金山, サンフランシスコ": "San Francisco",
    "西雅圖, 西雅图, シアトル": "Seattle",
    "溫哥華, 温哥华, バンクーバー": "Vancouver",
    "多倫多, 多伦多, トロント": "Toronto",
    "雪梨, 悉尼, シドニー": "Sydney",
    "柏林, ベルリン": "Berlin",
    "莫斯科, モスクワ": "Moscow",
    "羅馬, 罗马, ローマ": "Rome",
    "阿姆斯特丹, アムステルダム": "Amsterdam",
}

_PLACE_SUFFIXES = ("市", "縣", "县", "県", "都", "府", "區", "区", "省")


def city_key(name: str) -> str:
    return "".join(unicodedata.normalize("NFKC", name).casefold().split())


ALIASES: dict[str, str] = {
    city_key(spelling): english
    for spellings, english in _ALIASES.items()
    for spelling in spellings.split(", ")
}


def _has_cjk(text: str) -> bool:
    return any(
        "぀" <= char <= "ヿ" or "㐀" <= char <= "鿿" or "가" <= char <= "힯"
        for char in text
    )


_ENGLISH_NAMES = sorted(set(ALIASES.values()), key=len, reverse=True)


MAX_CITIES = 4


def cities_in(text: str) -> list[str]:
    folded = unicodedata.normalize("NFKC", text)
    key, where = "", []
    for index, char in enumerate(folded):
        for folded_char in char.casefold():
            if not folded_char.isspace():
                key += folded_char
                where.append(index)
    found: list[tuple[int, int, int, str, int]] = []
    for rank, spelling in enumerate(ALIASES):
        start = key.find(spelling)
        while start != -1:
            end = start + len(spelling)
            found.append((len(spelling), where[start], where[end - 1] + 1, spelling, rank))
            start = key.find(spelling, start + 1)
    lowered = folded.casefold()
    for rank, english in enumerate(_ENGLISH_NAMES, start=len(ALIASES)):
        for match in re.finditer(rf"(?<![a-z]){re.escape(english.casefold())}(?![a-z])", lowered):
            found.append((len(english), match.start(), match.end(), english, rank))
    taken: list[tuple[int, int, str]] = []
    for _, start, end, name, _ in sorted(found, key=lambda f: (-f[0], f[4], f[1])):
        if all(end <= other_start or start >= other_end for other_start, other_end, _ in taken):
            taken.append((start, end, name))
    cities: list[str] = []
    seen: set[str] = set()
    for _, _, name in sorted(taken):
        place = ALIASES.get(name, name)
        if place not in seen:
            seen.add(place)
            cities.append(name)
    return cities[:MAX_CITIES]


def geocoding_queries(city: str, language_code: str) -> list[tuple[str, str]]:
    name = city.strip()
    english = ALIASES.get(city_key(name))
    if english is not None:
        return [(english, "en")]
    queries = [(name, language_code)]
    if _has_cjk(name) and not name.endswith(_PLACE_SUFFIXES):
        queries.append((name + "市", language_code))
    return queries
