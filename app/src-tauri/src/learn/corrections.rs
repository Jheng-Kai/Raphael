use std::ops::Range;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Revision {
    pub pasted: String,
    pub sent: String,
}

pub const MIN_KEPT_SHARE: f64 = 0.5;

fn chars_of(text: &str) -> Vec<char> {
    let mut out = Vec::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

fn rfind(hay: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() || needle.len() > hay.len() {
        return None;
    }
    (0..=hay.len() - needle.len())
        .rev()
        .find(|&at| hay[at..at + needle.len()] == *needle)
}

fn rfind_ignoring_whitespace(hay: &[char], needle: &[char]) -> Option<Range<usize>> {
    let (squeezed, at): (Vec<char>, Vec<usize>) = hay
        .iter()
        .enumerate()
        .filter(|(_, c)| !c.is_whitespace())
        .map(|(i, &c)| (c, i))
        .unzip();
    let needle: Vec<char> = needle
        .iter()
        .copied()
        .filter(|c| !c.is_whitespace())
        .collect();
    let start = rfind(&squeezed, &needle)?;
    Some(at[start]..at[start + needle.len() - 1] + 1)
}

#[derive(Clone, Debug)]
pub struct Tracker {
    before: Vec<char>,
    span: Range<usize>,
    current: Vec<char>,
    origin: Vec<Option<usize>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Edit {
    old: Range<usize>,
    new: Range<usize>,
}

impl Tracker {
    pub fn new(field: &str, pasted: &str) -> Option<Self> {
        let before = chars_of(field);
        let pasted = chars_of(pasted.trim());
        let span = match rfind(&before, &pasted) {
            Some(at) => at..at + pasted.len(),
            None => rfind_ignoring_whitespace(&before, &pasted)?,
        };
        Some(Self {
            origin: (0..before.len()).map(Some).collect(),
            current: before.clone(),
            before,
            span,
        })
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn with_span(field: &str, span: Range<usize>) -> Option<Self> {
        let before = chars_of(field);
        if span.start >= span.end || span.end > before.len() {
            return None;
        }
        Some(Self {
            origin: (0..before.len()).map(Some).collect(),
            current: before.clone(),
            before,
            span,
        })
    }

    pub fn advanced(&self, text: &str) -> Self {
        self.advance(text, &[])
    }

    pub(super) fn without_paste(&self) -> String {
        self.before[..self.span.start]
            .iter()
            .chain(&self.before[self.span.end..])
            .collect()
    }

    pub(super) fn advanced_among_pastes(&self, text: &str) -> Self {
        let inside = |i: &Option<usize>| i.is_some_and(|at| self.span.contains(&at));
        let mut positions = self.origin.iter().enumerate().filter(|(_, i)| inside(i));
        let Some((start, _)) = positions.next() else {
            return self.advanced(text);
        };
        let end = positions.next_back().map_or(start, |(at, _)| at) + 1;
        self.advance(text, &[start, end])
    }

    fn advance(&self, text: &str, edges: &[usize]) -> Self {
        let next = chars_of(text);
        let mut origin = Vec::with_capacity(next.len());
        let mut old_start = 0;
        let mut new_start = 0;
        let cuts = edges.iter().filter_map(|&edge| {
            const SIDE: usize = 4;
            let anchor = self.current.get(edge.checked_sub(SIDE)?..edge + SIDE)?;
            let unique = |s: &[char]| {
                let mut matches = s
                    .windows(anchor.len())
                    .enumerate()
                    .filter(|(_, w)| *w == anchor);
                let (at, _) = matches.next()?;
                matches.next().is_none().then_some(at + SIDE)
            };
            unique(&self.current)?;
            Some((edge, unique(&next)?))
        });
        for (old_end, new_end) in cuts.chain([(self.current.len(), next.len())]) {
            if new_end < new_start {
                return self.advanced(text);
            }
            let old = &self.current[old_start..old_end];
            let new = &next[new_start..new_end];
            let prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
            let suffix = old[prefix..]
                .iter()
                .rev()
                .zip(new[prefix..].iter().rev())
                .take_while(|(a, b)| a == b)
                .count();
            origin.extend_from_slice(&self.origin[old_start..old_start + prefix]);
            origin.resize(new_end - suffix, None);
            origin.extend_from_slice(&self.origin[old_end - suffix..old_end]);
            (old_start, new_start) = (old_end, new_end);
        }
        Self {
            before: self.before.clone(),
            span: self.span.clone(),
            current: next,
            origin,
        }
    }

    pub fn kept(&self) -> f64 {
        let kept = self
            .origin
            .iter()
            .flatten()
            .filter(|&&i| self.span.contains(&i))
            .count();
        kept as f64 / self.span.len().max(1) as f64
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn edited(&self) -> bool {
        !self.edits_in_span().is_empty()
    }

    fn edits(&self) -> Vec<Edit> {
        let mut edits = Vec::new();
        let (mut old_at, mut new_at) = (0, 0);
        for (pos, origin) in self.origin.iter().enumerate() {
            let Some(i) = *origin else { continue };
            if i > old_at || pos > new_at {
                edits.push(Edit {
                    old: old_at..i,
                    new: new_at..pos,
                });
            }
            (old_at, new_at) = (i + 1, pos + 1);
        }
        if self.before.len() > old_at || self.current.len() > new_at {
            edits.push(Edit {
                old: old_at..self.before.len(),
                new: new_at..self.current.len(),
            });
        }
        edits
    }

    fn edits_in_span(&self) -> Vec<Edit> {
        self.edits()
            .into_iter()
            .filter(|edit| {
                if edit.old.is_empty() {
                    self.span.start < edit.old.start && edit.old.start < self.span.end
                } else {
                    self.span.start <= edit.old.start && edit.old.end <= self.span.end
                }
            })
            .collect()
    }

    pub fn revision(&self) -> Option<Revision> {
        let edits = self.edits();
        if edits.iter().any(|edit| {
            edit.old.start < self.span.end
                && edit.old.end > self.span.start
                && (edit.old.start < self.span.start || edit.old.end > self.span.end)
        }) {
            return None;
        }
        let mut positions: Vec<usize> = self
            .origin
            .iter()
            .enumerate()
            .filter_map(|(at, origin)| origin.filter(|i| self.span.contains(i)).map(|_| at))
            .collect();
        let mut end = positions.last().map_or(0, |at| at + 1);
        for edit in self.edits_in_span() {
            positions.push(edit.new.start);
            end = end.max(edit.new.end);
        }
        let start = positions.into_iter().min()?;
        let pasted: String = self.before[self.span.clone()].iter().collect();
        let sent: String = self.current[start..end.max(start)].iter().collect();
        (pasted != sent).then_some(Revision { pasted, sent })
    }
}

pub fn is_cjk(c: char) -> bool {
    matches!(c,
        '\u{3040}'..='\u{30FF}'
        | '\u{3400}'..='\u{4DBF}'
        | '\u{4E00}'..='\u{9FFF}'
        | '\u{AC00}'..='\u{D7AF}'
        | '\u{F900}'..='\u{FAFF}'
        | '\u{20000}'..='\u{2FFFF}')
}

#[cfg(test)]
pub(crate) fn changed_words(revision: &Revision) -> Vec<(String, String)> {
    fn tokens(text: &str) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        let mut start = None;
        for (at, c) in text.char_indices() {
            let latin = c.is_alphanumeric() && !is_cjk(c);
            if latin {
                start.get_or_insert(at);
                continue;
            }
            if let Some(from) = start.take() {
                out.push((from, at));
            }
            if !c.is_whitespace() {
                out.push((at, at + c.len_utf8()));
            }
        }
        if let Some(from) = start {
            out.push((from, text.len()));
        }
        out
    }
    let (old_text, new_text) = (&revision.pasted, &revision.sent);
    let (old, new) = (tokens(old_text), tokens(new_text));
    let word = |text: &str, (a, b): (usize, usize)| text[a..b].to_owned();
    let (old_words, new_words): (Vec<String>, Vec<String>) = (
        old.iter().map(|t| word(old_text, *t)).collect(),
        new.iter().map(|t| word(new_text, *t)).collect(),
    );
    let mut lcs = vec![vec![0usize; new.len() + 1]; old.len() + 1];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            lcs[i][j] = if old_words[i] == new_words[j] {
                lcs[i + 1][j + 1] + 1
            } else {
                lcs[i + 1][j].max(lcs[i][j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    let mut runs = Vec::new();
    type Span = Option<(usize, usize)>;
    let (mut from, mut to): (Span, Span) = (None, None);
    let widen = |span: &mut Span, (a, b): (usize, usize)| {
        *span = Some(span.map_or((a, b), |(start, _)| (start, b)));
    };
    loop {
        let same = i < old.len() && j < new.len() && old_words[i] == new_words[j];
        if same || (i == old.len() && j == new.len()) {
            if let (Some((a, b)), Some((c, d))) = (from.take(), to.take()) {
                runs.push((old_text[a..b].to_owned(), new_text[c..d].to_owned()));
            }
            if !same {
                break;
            }
            i += 1;
            j += 1;
        } else if j < new.len() && (i == old.len() || lcs[i][j + 1] >= lcs[i + 1][j]) {
            widen(&mut to, new[j]);
            j += 1;
        } else {
            widen(&mut from, old[i]);
            i += 1;
        }
    }
    runs
}

#[cfg(test)]
mod tests {
    use super::*;

    fn learned(pasted: &str, snapshots: &[&str]) -> Option<(String, String)> {
        let mut tracker = Tracker::new(snapshots[0], pasted).expect("the pasted text is found");
        for text in &snapshots[1..] {
            tracker = tracker.advanced(text);
        }
        tracker.revision().map(|r| (r.pasted, r.sent))
    }

    fn learned_after(pasted: &str, replacements: &[(&str, &str)]) -> Option<(String, String)> {
        let mut snapshots = vec![pasted.to_owned()];
        for (from, to) in replacements {
            let last = snapshots.last().unwrap();
            assert!(last.contains(from), "{from} is in {last}");
            snapshots.push(last.replacen(from, to, 1));
        }
        let snapshots: Vec<&str> = snapshots.iter().map(String::as_str).collect();
        learned(pasted, &snapshots)
    }

    fn pair(pasted: &str, sent: &str) -> Option<(String, String)> {
        Some((pasted.to_owned(), sent.to_owned()))
    }

    const NONE: Option<(String, String)> = None;

    const PASTED: &str = "我昨天買了一支新的首機，拍照很漂亮，電池也很耐用，整體來說我很滿意";

    #[test]
    fn the_pasted_text_is_found_after_what_was_there() {
        let tracker = Tracker::new(&format!("哈囉\r\n{PASTED}"), PASTED).unwrap();
        assert_eq!(tracker.span, 3..3 + PASTED.chars().count());
    }

    #[test]
    fn line_breaks_match_whatever_the_field_uses() {
        let pasted = "第一行\r\n第二行";
        assert!(Tracker::new("第一行\n第二行", pasted).is_some());
        assert!(Tracker::new("第一行\r第二行", pasted).is_some());
    }

    #[test]
    fn whitespace_the_editor_dropped_does_not_hide_the_pasted_text() {
        let tracker = Tracker::new("前面 第一行第二行", "第一行\n第二行").unwrap();
        assert_eq!(tracker.span, 3..9);
    }

    #[test]
    fn the_last_occurrence_is_taken() {
        let tracker = Tracker::new("好的。好的。", "好的。").unwrap();
        assert_eq!(tracker.span, 3..6);
    }

    #[test]
    fn a_known_span_is_followed_even_when_the_text_occurs_again_after_it() {
        let field = "Wornote is here and Wornote again";
        assert_eq!(Tracker::new(field, "Wornote").unwrap().span, 20..27);
        let tracker = Tracker::with_span(field, 0..7).unwrap();
        let tracker = tracker.advanced("Wordnote is here and Wornote again");
        let revision = tracker.revision().unwrap();
        assert_eq!(revision.pasted, "Wornote");
        assert_eq!(revision.sent, "Wordnote");
    }

    #[test]
    fn only_a_change_inside_the_pasted_text_counts_as_an_edit() {
        let pasted = "Use Wornote for this";
        let field = format!("PS> {pasted} and more");
        let tracker = Tracker::new(&field, pasted).unwrap();
        assert!(!tracker.edited());
        assert!(
            !tracker
                .advanced("PS2> Use Wornote for this and more")
                .edited()
        );
        assert!(
            !tracker
                .advanced("PS> Use Wornote for this and more more")
                .edited()
        );
        assert!(
            tracker
                .advanced("PS> Use Wordnote for this and more")
                .edited()
        );
        assert!(tracker.advanced("PS> Use Wornote this and more").edited());
        assert!(
            tracker
                .advanced("PS> Use Wornote for that and more")
                .edited()
        );
    }

    #[test]
    #[allow(
        clippy::reversed_empty_ranges,
        reason = "a reversed span is one of the cases"
    )]
    fn a_span_that_is_empty_or_outside_the_text_starts_nothing() {
        assert!(Tracker::with_span("abc", 1..1).is_none());
        assert!(Tracker::with_span("abc", 2..1).is_none());
        assert!(Tracker::with_span("abc", 0..4).is_none());
        assert!(Tracker::with_span("abc", 0..3).is_some());
        assert!(Tracker::with_span("", 0..0).is_none());
    }

    #[test]
    fn a_field_without_the_pasted_text_is_not_tracked() {
        assert!(Tracker::new("別的東西", PASTED).is_none());
        assert!(Tracker::new("", PASTED).is_none());
        assert!(Tracker::new("什麼", "   ").is_none());
    }

    #[test]
    fn no_edit_is_no_revision() {
        assert_eq!(learned(PASTED, &[PASTED, PASTED]), NONE);
    }

    #[test]
    fn a_word_typed_over_gives_the_whole_dictated_span() {
        let fixed = PASTED.replacen("首機", "手機", 1);
        assert_eq!(
            learned_after(PASTED, &[("首機", "手機")]),
            pair(PASTED, &fixed)
        );
        let pasted = "Please ask Allice to confirm the meeting tomorrow.";
        assert_eq!(
            learned_after(pasted, &[("Allice", "Alice")]),
            pair(pasted, "Please ask Alice to confirm the meeting tomorrow.")
        );
    }

    #[test]
    fn a_word_selected_and_retyped_the_same_is_no_revision() {
        assert_eq!(
            learned_after(PASTED, &[("電池", ""), ("漂亮，也", "漂亮，電池也")]),
            NONE
        );
        assert_eq!(
            learned_after(
                "Please ask Alice about the release plan today.",
                &[("ask Alice", "ask "), ("ask ", "ask Alice")]
            ),
            NONE
        );
    }

    #[test]
    fn deletions_and_insertions_are_revisions_too() {
        assert!(learned_after(PASTED, &[("新的首機", "新的")]).is_some());
        assert!(learned_after(PASTED, &[("拍照", "拍照和錄影")]).is_some());
    }

    #[test]
    fn several_edits_are_one_revision() {
        let pasted = "Ask Jon and Mery about Zentrova today";
        assert_eq!(
            learned_after(
                pasted,
                &[("Jon", "John"), ("Mery", "Mary"), ("Zentrova", "Zentrovo")]
            ),
            pair(pasted, "Ask John and Mary about Zentrovo today")
        );
    }

    #[test]
    fn edits_outside_the_pasted_text_do_not_count() {
        let before = format!("舊的首機。{PASTED}");
        let fixed = format!("舊的手提電話。{PASTED}");
        let added = format!("{fixed}你覺得呢");
        assert_eq!(learned(PASTED, &[&before, &fixed, &added]), NONE);
    }

    #[test]
    fn an_edit_across_an_edge_of_the_pasted_text_is_no_revision() {
        let field = format!("前面{PASTED}");
        let crossing = field.replacen("前面我", "你", 1);
        assert_eq!(learned(PASTED, &[&field, &crossing]), NONE);
    }

    #[test]
    fn text_typed_after_the_dictation_is_left_out() {
        let fixed = PASTED.replacen("首機", "手機", 1);
        assert_eq!(
            learned(PASTED, &[PASTED, &fixed, &format!("{fixed} 謝謝")]),
            pair(PASTED, &fixed)
        );
    }

    #[test]
    fn the_changed_words_of_a_revision_name_each_replaced_stretch() {
        let revision = Revision {
            pasted: "Use Wornote and Open Router for 首機".into(),
            sent: "Use Wordnote and OpenRouter for 電話 now".into(),
        };
        assert_eq!(
            changed_words(&revision),
            [
                ("Wornote".to_owned(), "Wordnote".to_owned()),
                ("Open Router".to_owned(), "OpenRouter".to_owned()),
                ("首機".to_owned(), "電話 now".to_owned()),
            ]
        );
    }

    #[test]
    fn kept_drops_when_the_field_is_cleared() {
        let tracker = Tracker::new(PASTED, PASTED).unwrap();
        assert_eq!(tracker.kept(), 1.0);
        assert_eq!(tracker.advanced("").kept(), 0.0);
        let fixed = PASTED.replacen("首機", "手機", 1);
        assert!(tracker.advanced(&fixed).kept() > MIN_KEPT_SHARE);
    }
}
