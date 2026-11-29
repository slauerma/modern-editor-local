// Synthetic acceptance manuscripts. The interruption fixture writes a readiness
// file and a heartbeat into its disposable build snapshot. The loop is bounded.
export { sampleBitmap } from '../../tests/fixtures/sample-bitmap.ts';

export const anchor = 'The first distinct paragraph introduces the allocation problem.';
export const article = [
  '\\documentclass{article}', '\\begin{document}', anchor, '',
  'The second sentence is provisional.', '', '\\newpage',
  'A distinct second page cites the synthetic note~\\cite{pilot}.',
  '\\bibliographystyle{plain}', '\\bibliography{references}', '\\end{document}', ''
].join('\n');
export const bibliography = '@misc{pilot, author={Pilot, Robin}, title={Verification of Synthetic Citations}, year={2026}}\n';
export const proposal = 'The second sentence is precise.';
export const unicodeLine = 'Café résumé: naïve façade.';
export const unicodeArticle = [
  '\\documentclass{article}', '\\usepackage{fontspec}', '\\begin{document}', unicodeLine, '\\end{document}', ''
].join('\n');
export const deck = String.raw`\documentclass{beamer}
\usepackage{graphicx}
\begin{document}
\begin{frame}{Bitmap verification}
The four quadrants have distinct colors.

\includegraphics[width=4cm,natwidth=8,natheight=4]{figures/grid.bmp}
\end{frame}
\end{document}
`;
export const interrupt = String.raw`\documentclass{article}
\begin{document}
\newwrite\pilotflag
\immediate\openout\pilotflag=started.txt
\immediate\write\pilotflag{started}\immediate\closeout\pilotflag
\newcount\nexttick\newcount\guard
\pdfresettimer
\loop
  \advance\guard by 1
  \ifnum\pdfelapsedtime>\nexttick
    \immediate\openout\pilotflag=heartbeat.txt
    \immediate\write\pilotflag{\the\nexttick}
    \immediate\closeout\pilotflag
    \advance\nexttick by 16384
  \fi
  \ifnum\pdfelapsedtime>1966080 \guard=2000000000\fi
\ifnum\guard<2000000000 \repeat
\immediate\openout\pilotflag=finished.txt
\immediate\write\pilotflag{finished}\immediate\closeout\pilotflag
The bounded cancellation test ran to completion.
\end{document}
`;
