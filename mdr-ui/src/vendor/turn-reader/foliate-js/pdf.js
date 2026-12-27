// Native PDF rendering in mdr-browser is handled by Chromium's built-in PDFium
// engine rather than bundling pdf.js inside foliate-js.
export async function makePDF() {
  throw new Error('PDF files are handled by Chromium native PDFium in mdr://reader')
}
