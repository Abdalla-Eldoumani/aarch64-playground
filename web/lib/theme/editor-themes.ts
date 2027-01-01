import type { ITheme } from "@xterm/xterm";
import { themeInfo, type ThemeId } from "@/lib/theme/themes";
import { ANSI, mix, THEME_TOKENS } from "@/lib/theme/tokens";

/** Monaco's theme shape (IStandaloneThemeData), restated so this module stays free of the editor. */
export interface MonacoThemeData {
  base: "vs" | "vs-dark" | "hc-black";
  inherit: boolean;
  rules: { token: string; foreground: string; fontStyle?: string }[];
  colors: Record<string, string>;
}

/**
 * The editor theme for one site theme; monaco-setup.ts registers it as `arm64-<id>`.
 *
 * `colourIds` is every colour Monaco can draw: its colour registry in the
 * browser, the installed package's source in the tests. Monaco paints any id a
 * theme leaves out in its own stock grey, blue or gold, which no theme test
 * measures, so every id takes a token here: the named ones below, the rest by
 * the kind of thing their name says they paint. There is no fallback: an id
 * no rule places is left out, and the editor-theme test names it.
 */
export function monacoTheme(id: ThemeId, colourIds: readonly string[]): MonacoThemeData {
  const t = THEME_TOKENS[id];
  const light = themeInfo(id).kind === "light";
  const hc = id === "high-contrast";
  // Token rules take RRGGBB without the hash.
  const ink = (hex: string) => hex.slice(1, 7);
  const clear = `${t.paper}00`;
  // Monaco's extra outlines, drawn only in high contrast as its own hc themes do.
  const edge = hc ? t.soft : clear;
  const activeEdge = hc ? t.pen : clear;
  // The caret's line: half a hover, so the marker on the next line stays the louder.
  const caretLine = `${t.ink}0a`;
  // Widgets are paper. A row under the pointer is tinted, the chosen one twice as much.
  const hover = t.hover;
  const chosen = mix(t.ink, 0.16, t.paper);
  // Other places the word or match under the caret appears: the selection, fainter.
  // Monaco lays it twice there once the word is chosen, and that stays the fainter too.
  const echo = `${t.pen}11`;
  const shadow = hc ? clear : light ? `${t.ink}29` : `${t.desk}b3`;

  const named: Record<string, string> = {
    // The paper under the code.
    foreground: t.ink,
    "editor.background": t.paper,
    "editor.foreground": t.ink,
    "editorGutter.background": t.paper,
    "editorOverviewRuler.background": t.paper,
    "editorStickyScroll.background": t.paper,
    "editorStickyScrollGutter.background": t.paper,
    "editorStickyScrollHover.background": caretLine,
    "editorMarkerNavigation.background": t.paper,
    "breadcrumb.background": t.paper,
    "minimap.background": t.paper,
    "scrollbar.background": clear,
    "editor.lineHighlightBackground": caretLine,
    "editor.inactiveLineHighlightBackground": caretLine,
    // Monaco boxes the caret line whenever a theme names this colour.
    "editor.lineHighlightBorder": clear,
    "editor.selectionBackground": t.sel,
    "editor.inactiveSelectionBackground": t.sel,
    "selection.background": t.sel,
    // Monaco reads this in its high-contrast themes alone. In the others a
    // selected word keeps its own ink, which the selection is faint enough for.
    "editor.selectionForeground": t.ink,
    "editorLineNumber.foreground": t.soft,
    "editorLineNumber.activeForeground": t.soft,
    "editorActiveLineNumber.foreground": t.soft,
    "editorLineNumber.dimmedForeground": t.soft,
    // The caret is the student's, so it is ink.
    "editorCursor.foreground": t.ink,
    "editorCursor.background": t.paper,
    "editorMultiCursor.primary.foreground": t.ink,
    "editorMultiCursor.primary.background": t.paper,
    "editorMultiCursor.secondary.foreground": t.ink,
    "editorMultiCursor.secondary.background": t.paper,
    "editor.compositionBorder": t.ink,
    "editorWhitespace.foreground": t.edge,
    "editorRuler.foreground": t.line,
    "editorGutter.foldingControlForeground": t.soft,
    "editor.foldPlaceholderForeground": t.soft,
    "editor.placeholder.foreground": t.soft,
    "editorGhostText.foreground": t.soft,
    "editorGhostText.background": clear,
    "editorCodeLens.foreground": t.soft,
    "editorLink.activeForeground": t.ink,
    // Brackets are plain text in assembly; a matched pair is echoed and boxed.
    "editorBracketHighlight.unexpectedBracket.foreground": t.pencil,
    "editorBracketMatch.foreground": t.ink,
    "editorBracketMatch.background": echo,
    "editorBracketMatch.border": t.soft,
    // Only the alpha of these counts: code is never faded.
    "editorUnnecessaryCode.opacity": `${t.ink}FF`,
    "minimap.foregroundOpacity": `${t.ink}FF`,

    // Lint marks: only an error is in pencil, so a warning is the quieter of
    // the two. The fills stay clear so the code under them keeps its contrast.
    "editorError.foreground": t.pencil,
    "editorWarning.foreground": t.soft,
    "editorInfo.foreground": t.pen,
    "editorHint.foreground": t.soft,
    "editorError.background": clear,
    "editorWarning.background": clear,
    "editorInfo.background": clear,
    "editorError.border": hc ? t.pencil : clear,
    "editorWarning.border": hc ? t.soft : clear,
    "editorInfo.border": hc ? t.pen : clear,
    "editorHint.border": edge,
    "editorUnicodeHighlight.background": clear,
    "editorUnicodeHighlight.border": t.soft,
    "problemsErrorIcon.foreground": t.pencil,
    "problemsWarningIcon.foreground": t.soft,
    "problemsInfoIcon.foreground": t.pen,
    "editorMarkerNavigationError.background": t.pencil,
    "editorMarkerNavigationWarning.background": t.soft,
    "editorMarkerNavigationInfo.background": t.pen,
    "editorMarkerNavigationError.headerBackground": t.paper,
    "editorMarkerNavigationWarning.headerBackground": t.paper,
    "editorMarkerNavigationInfo.headerBackground": t.paper,
    "editorLightBulb.foreground": t.soft,
    "editorLightBulbAutoFix.foreground": t.pen,
    "editorLightBulbAi.foreground": t.pen,

    // The match the find box is on is selected, and the selection's tint lies
    // under it already: a second one left too little under its letters. The
    // other matches keep the paper, and an outline tells which is which. A
    // named ink replaces the token colours, so both are ink.
    "editor.findMatchBackground": clear,
    "editor.findMatchForeground": t.ink,
    "editor.findMatchBorder": t.pen,
    "editor.findMatchHighlightBackground": clear,
    "editor.findMatchHighlightForeground": t.ink,
    "editor.findMatchHighlightBorder": t.soft,
    // High contrast draws the edge below around the lines searched, and no fill.
    "editor.findRangeHighlightBackground": hc ? clear : echo,
    "editor.findRangeHighlightBorder": activeEdge,
    "editor.wordHighlightBackground": echo,
    "editor.wordHighlightStrongBackground": echo,
    "editor.wordHighlightTextBackground": echo,
    "editor.selectionHighlightBackground": echo,
    "editor.symbolHighlightBackground": echo,
    "editor.hoverHighlightBackground": echo,
    "editor.rangeHighlightBackground": echo,
    "editor.linkedEditingBackground": echo,
    "editor.snippetTabstopHighlightBackground": echo,
    "editor.snippetFinalTabstopHighlightBackground": clear,
    "editor.foldBackground": echo,
    "editor.wordHighlightBorder": activeEdge,
    "editor.wordHighlightStrongBorder": activeEdge,
    "editor.wordHighlightTextBorder": activeEdge,
    "editor.selectionHighlightBorder": activeEdge,
    "editor.symbolHighlightBorder": activeEdge,
    "editor.rangeHighlightBorder": activeEdge,
    "editor.snippetTabstopHighlightBorder": activeEdge,
    "editor.snippetFinalTabstopHighlightBorder": t.soft,

    // The overview ruler at the editor's right edge: the same marks, as ticks.
    "editorOverviewRuler.border": t.line,
    "editorOverviewRuler.errorForeground": t.pencil,
    "editorOverviewRuler.warningForeground": t.soft,
    "editorOverviewRuler.infoForeground": t.pen,
    "editorOverviewRuler.findMatchForeground": t.pen,
    "editorOverviewRuler.rangeHighlightForeground": t.soft,
    "editorOverviewRuler.selectionHighlightForeground": t.soft,
    "editorOverviewRuler.wordHighlightForeground": t.soft,
    "editorOverviewRuler.wordHighlightStrongForeground": t.soft,
    "editorOverviewRuler.wordHighlightTextForeground": t.soft,
    "editorOverviewRuler.bracketMatchForeground": t.soft,
    "minimap.errorHighlight": t.pencil,
    "minimap.warningHighlight": t.soft,
    "minimap.infoHighlight": t.pen,
    "minimap.findMatchHighlight": t.pen,
    "minimap.selectionHighlight": t.sel,
    "minimap.selectionOccurrenceHighlight": echo,
    // Scroll thumbs as the page's own, see-through so code under them shows.
    "scrollbarSlider.background": `${t.edge}99`,
    "scrollbarSlider.hoverBackground": `${t.soft}99`,
    "scrollbarSlider.activeBackground": `${t.soft}CC`,
    "minimapSlider.background": `${t.edge}66`,
    "minimapSlider.hoverBackground": `${t.soft}66`,
    "minimapSlider.activeBackground": `${t.soft}99`,

    // Text inside the hover card, the find box and the suggestion list.
    descriptionForeground: t.soft,
    disabledForeground: t.soft,
    // "No results" is drawn in the error colour.
    errorForeground: t.pencil,
    "icon.foreground": t.soft,
    focusBorder: t.pen,
    contrastBorder: edge,
    contrastActiveBorder: activeEdge,
    "widget.border": edge,
    "editorWidget.resizeBorder": t.edge,
    "editorHoverWidget.statusBarBackground": t.hover,
    "editorSuggestWidgetStatus.foreground": t.soft,
    "textLink.foreground": t.ink,
    "textLink.activeForeground": t.ink,
    "textCodeBlock.background": t.hover,
    "textPreformat.background": t.hover,
    "textPreformat.border": edge,
    "textBlockQuote.background": t.hover,
    "textSeparator.foreground": t.edge,
    // Edges Monaco draws only in high contrast.
    "editorStickyScroll.border": edge,
    "editorUnnecessaryCode.border": edge,
    "editorGhostText.border": edge,
    // The find box's field and toggles.
    "input.background": t.paper,
    "input.border": t.soft,
    "input.placeholderForeground": t.soft,
    "inputOption.activeBackground": chosen,
    "inputOption.activeBorder": t.ink,
    "inputOption.hoverBackground": hover,
    "inputValidation.errorBackground": t.paper,
    "inputValidation.errorBorder": t.pencil,
    "inputValidation.warningBackground": t.paper,
    "inputValidation.warningBorder": t.soft,
    "inputValidation.infoBackground": t.paper,
    "inputValidation.infoBorder": t.pen,
    "toolbar.activeBackground": chosen,
    "actionBar.toggledBackground": chosen,
    "sash.hoverBorder": t.pen,
    "progressBar.background": t.pen,
    // Keyboard chips in the menu and the command list.
    "keybindingLabel.background": t.hover,
    "pickerGroup.foreground": t.soft,
    "list.deemphasizedForeground": t.soft,
    "list.errorForeground": t.pencil,
    "list.warningForeground": t.soft,
    "list.invalidItemForeground": t.soft,
    "list.dropBetweenBackground": t.pen,
    "list.filterMatchBackground": echo,
    "list.filterMatchBorder": activeEdge,
    // The command list keeps focus in its filter field, so its chosen row is
    // "inactive focus": the fill marks it, with no outline as well.
    "list.inactiveFocusOutline": activeEdge,
    "listFilterWidget.noMatchesOutline": t.pencil,
    "menu.separatorBackground": t.edge,
    "menu.selectionBorder": activeEdge,
    "tree.tableOddRowsBackground": clear,
    "tree.inactiveIndentGuidesStroke": t.line,
    "tree.tableColumnsBorder": t.line,
    // Controls Monaco's own dialogs use.
    "button.background": t.btn,
    "button.foreground": t["btn-ink"],
    "button.hoverBackground": t.btn,
    "button.separator": t["btn-ink"],
    "button.border": edge,
    "button.secondaryBackground": t.hover,
    "button.secondaryHoverBackground": t.paper,
    "button.secondaryBorder": t.soft,
    "badge.background": t.btn,
    "badge.foreground": t["btn-ink"],
    "activityErrorBadge.background": t.pencil,
    "activityErrorBadge.foreground": t.paper,
    "activityWarningBadge.background": t.soft,
    "activityWarningBadge.foreground": t.paper,
    "checkbox.background": t.paper,
    "checkbox.border": t.soft,
    "checkbox.selectBorder": t.soft,
    "checkbox.disabled.foreground": t.soft,
    "dropdown.background": t.paper,
    "dropdown.border": t.soft,
    "radio.activeBackground": chosen,
    "radio.activeBorder": t.ink,
    "radio.inactiveBackground": clear,
    "radio.inactiveForeground": t.soft,
    "radio.inactiveBorder": t.soft,
    "breadcrumb.foreground": t.soft,
    "search.resultsInfoForeground": t.soft,
    "searchEditor.findMatchBackground": echo,
    "searchEditor.findMatchBorder": activeEdge,
    "charts.foreground": t.ink,
    "charts.lines": t.edge,
    "charts.red": t.pencil,
    "charts.blue": t.ink,
    "charts.yellow": t.ink,
    "charts.orange": t.soft,
    "charts.green": t.pen,
    "charts.purple": t.pen,
    "chart.line": t.pen,
    "chart.axis": t.soft,
    "chart.guide": t.line,

    // Views this editor never opens (peek, diff, merge, inline edits), set so
    // none is left at a stock colour either.
    "peekView.border": t.edge,
    "peekViewEditor.background": t.hover,
    "peekViewEditorGutter.background": t.hover,
    "peekViewEditorStickyScroll.background": t.hover,
    "peekViewEditorStickyScrollGutter.background": t.hover,
    "peekViewEditor.matchHighlightBackground": echo,
    "peekViewEditor.matchHighlightBorder": activeEdge,
    "peekViewResult.matchHighlightBackground": echo,
    "peekViewResult.lineForeground": t.soft,
    "peekViewTitleDescription.foreground": t.soft,
    "diffEditor.border": edge,
    "diffEditor.diagonalFill": t.line,
    "diffEditor.move.border": t.edge,
    "diffEditor.moveActive.border": t.pen,
    "diffEditor.unchangedCodeBackground": t.hover,
    "diffEditor.unchangedRegionBackground": t.hover,
    "diffEditor.unchangedRegionForeground": t.soft,
    "merge.border": edge,
    "merge.currentHeaderBackground": `${t.pen}66`,
    "merge.currentContentBackground": `${t.pen}26`,
    "merge.incomingHeaderBackground": `${t.pen}66`,
    "merge.incomingContentBackground": `${t.pen}26`,
    "merge.commonHeaderBackground": `${t.soft}66`,
    "merge.commonContentBackground": `${t.soft}26`,
    "editorOverviewRuler.currentContentForeground": t.pen,
    "editorOverviewRuler.incomingContentForeground": t.pen,
    "editorOverviewRuler.commonContentForeground": t.soft,
    "multiDiffEditor.headerBackground": t.hover,
    "multiDiffEditor.background": t.paper,
    "inlineEdit.gutterIndicator.background": t.paper,
    "inlineEdit.gutterIndicator.primaryBackground": t.btn,
    "inlineEdit.gutterIndicator.primaryForeground": t["btn-ink"],
    "inlineEdit.gutterIndicator.primaryBorder": t.pen,
    "inlineEdit.gutterIndicator.successfulBackground": t.pen,
    "inlineEdit.gutterIndicator.successfulForeground": t.paper,
    "inlineEdit.gutterIndicator.successfulBorder": t.pen,
    "inlineEdit.tabWillAcceptModifiedBorder": t.pen,
    "inlineEdit.tabWillAcceptOriginalBorder": t.pen,
  };

  // The rest, by what the name says the colour paints. First match wins.
  const byKind: [RegExp, string][] = [
    // A suggestion's icon takes the colour of what it names in the code.
    [/^symbolIcon\.(function|method|constructor|variable|field|property)Foreground$/, t.ink],
    [/^symbolIcon\.(reference|module|namespace)Foreground$/, t.print],
    [/^symbolIcon\.\w+Foreground$/, t.soft],
    // Indentation and bracket guides are hairlines; the active one is firmer.
    [/^editor(IndentGuide|BracketPairGuide)\.active\w*$/, t.edge],
    [/^editor(IndentGuide|BracketPairGuide)\.\w+$/, t.line],
    // Brackets in assembly are plain text, at every depth.
    [/^editorBracketHighlight\.foreground\d$/, t.ink],
    // Diff and inline-edit fills: added in pen, removed in pencil.
    [/(inserted|modified)\w*Background$/i, `${t.pen}26`],
    [/(removed|original)\w*Background$/i, `${t.pencil}26`],
    [/(inserted|modified)\w*(Foreground|Border)$/i, t.pen],
    [/(removed|original)\w*(Foreground|Border)$/i, t.pencil],
    [/[Ss]hadow$/, shadow],
    [/[Hh]overBackground$/, hover],
    [/([Ss]election|[Ss]elected|[Ff]ocus|[Dd]rop)Background$/, chosen],
    // Matched letters: pen on a plain or hovered row, ink on the chosen one.
    [/[Ff]ocusHighlightForeground$/, t.ink],
    [/[Hh]ighlightForeground$/, t.pen],
    // Widget and row text, and the surface every widget sits on.
    [/[Ff]oreground$/, t.ink],
    [/[Bb]ackground$/, t.paper],
    [/[Ff]ocusOutline$/, t.pen],
    [/[Oo]utline$/, activeEdge],
    [/([Bb]order|[Ss]troke)$/, t.edge],
  ];

  const colors = { ...named };
  for (const colourId of colourIds) {
    if (colourId in colors) continue;
    const kind = byKind.find(([pattern]) => pattern.test(colourId));
    if (kind) colors[colourId] = kind[1];
  }
  return {
    base: hc ? "hc-black" : light ? "vs" : "vs-dark",
    inherit: true,
    rules: [
      { token: "keyword", foreground: ink(t.ink), fontStyle: "bold" },
      { token: "register", foreground: ink(t.ink) },
      { token: "number", foreground: ink(t["code-number"]) },
      { token: "string", foreground: ink(t["code-string"]) },
      // globals.css sets what is italic in the editor in the pen face.
      { token: "comment", foreground: ink(t.soft), fontStyle: "italic" },
      { token: "label", foreground: ink(t.print), fontStyle: "bold" },
    ],
    colors,
  };
}

/**
 * The terminal palette for one site theme. The one slot a program uses as a
 * background (black on dark themes, white on light ones) is a tint of the
 * paper; every other slot is an ink that reads on it. The bright variants
 * lean toward the ink, so they read at least as well as their base colour.
 */
export function xtermTheme(id: ThemeId): ITheme {
  const t = THEME_TOKENS[id];
  const light = themeInfo(id).kind === "light";
  const hue = ANSI[id];
  const bright = (hex: string) => mix(t.ink, 0.35, hex);
  return {
    background: t.paper,
    foreground: t.ink,
    cursor: t.ink,
    cursorAccent: t.paper,
    selectionBackground: t.sel,
    black: light ? t.ink : t.hover,
    white: light ? t.hover : t.soft,
    brightBlack: t.soft,
    brightWhite: light ? t.soft : t.ink,
    ...hue,
    brightRed: bright(hue.red),
    brightGreen: bright(hue.green),
    brightYellow: bright(hue.yellow),
    brightBlue: bright(hue.blue),
    brightMagenta: bright(hue.magenta),
    brightCyan: bright(hue.cyan),
  };
}
