import pytest

from raphael_core.computer.on_screen import on_screen_fragment

EVERYWHERE = [
    "cp report.pdf report-$(date +%F).pdf", "cat ${NOTES}/today.md", "wc -l $(git ls-files 'docs/*.txt') README.md",
    "cp {january,february}.csv totals/", "cp {plan.pdf,notes.txt} totals/", "python3 build.py &>build.txt", "python3 build.py >&build.txt",
    "python3 build.py &>> build.txt; cat build.txt", "git show HEAD@{1}:notes.md", "xargs -I{} cp {} out/{}.txt",
    "echo $((start + 1))", "echo $(( start + 1 )) ${start} ${start:-1}", "echo $(date) start of the day", "ls {1..3}.txt",
    "diff <(sort a.txt) <(sort b.txt)",
]
ON_A_MAC = [
    "cp january.csv \\\n  february.csv \\\n  totals/", "gh issue list --state \\\n  open", "echo $(date) open tickets",
    "case $f in *.md) echo text;; *.pdf) echo pages;; esac", "files=(a.txt b.txt)\ncat $files", "files=(\n  a.txt\n  b.txt\n)",
    ">out.txt echo hello", "cp a.pdf a-`date +%F`.pdf", "echo ${day:-$(date +%F)}.txt",
]
ON_WINDOWS = [
    "Copy-Item (Join-Path $a b.txt) c.txt", "Copy-Item a.pdf `\n  b.pdf", "Copy-Item a.pdf a-$(Get-Date -Format yyyy).pdf",
    "Get-Content ${notes}/today.md", "if (Test-Path a.txt) { Get-Content a.txt } else { Get-Content b.txt }",
]


@pytest.mark.parametrize("platform,command", [*(("darwin", command) for command in EVERYWHERE + ON_A_MAC),
                                              *(("linux", command) for command in EVERYWHERE + ON_A_MAC),
                                              *(("win32", command) for command in EVERYWHERE + ON_WINDOWS)])
def test_what_stands_in_brackets_in_a_word_or_after_one_is_no_command_of_its_own(platform, command):
    assert on_screen_fragment(command, platform) == ""


@pytest.mark.parametrize("platform,command,fragment", [
    ("darwin", "cp a.pdf $(open -a Preview)", "open -a Preview"), ("darwin", "diff <(open notes.txt) b.txt", "open notes.txt"),
    ("darwin", "cat ${NOTES}/today.md; open notes.txt", "open notes.txt"), ("darwin", "cat $(ls) && open notes.txt", "open notes.txt"),
    ("darwin", "python3 build.py &>build.txt && open build.txt", "open build.txt"), ("darwin", "echo ${day:-$(open notes.txt)}", "open notes.txt"),
    ("darwin", "show() { open \"$1\"; }", 'open "$1"'), ("darwin", "for f (*.pdf) open $f", "open $f"),
    ("darwin", "(cd docs; open notes.txt)", "open notes.txt"), ("darwin", "case $f in *.pdf) open $f;; esac", "open $f"),
    ("darwin", "open \\\n  notes.txt", "open notes.txt"), ("darwin", "ls\\\\\nopen notes.txt", "open notes.txt"),
    ("win32", "Get-Date $(Start-Process notepad)", "Start-Process notepad"), ("win32", "foreach($f in gci *.pdf){ii $f}", "ii $f"),
    ("win32", "if (Test-Path a.pdf) { ii a.pdf }", "ii a.pdf"), ("win32", "Get-Item (Join-Path $a b.txt); .\\b.txt", ".\\b.txt"),
    ("win32", "cd C:\\work\\\nii plan.pdf", "ii plan.pdf"),
])
def test_a_command_inside_the_brackets_or_after_a_separator_is_still_read(platform, command, fragment):
    assert on_screen_fragment(command, platform) == fragment


@pytest.mark.parametrize("command", ["https://example.com", "./report.pdf", "notes.txt"])
def test_only_windows_opens_a_document_or_an_address_typed_as_the_command(command):
    assert (on_screen_fragment(command, "win32"), on_screen_fragment(command, "darwin"), on_screen_fragment(command, "linux")) == (command, "", "")
