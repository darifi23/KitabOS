import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export const isPdf = (buf) => buf && buf.length > 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-';
export const isPng = (buf) =>
  buf && buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
export const isJpeg = (buf) => buf && buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;

export async function pdfPageCount(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.getPageCount();
}

/** Truncated preview: a brand-new PDF containing only the first N pages. */
export async function makePreview(bytes, previewPages) {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const total = src.getPageCount();
  // Never expose the whole book: keep at least one page back when possible.
  const count = total > 1 ? Math.max(1, Math.min(previewPages || 3, total - 1)) : 1;
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, Array.from({ length: count }, (_, i) => i));
  pages.forEach((p) => out.addPage(p));
  return { bytes: await out.save(), pageCount: count, totalPages: total };
}

/** Generated sample book for seed data (Latin text only — standard PDF fonts). */
export async function makeSamplePdf(title, author, pages = 12) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const body = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    const page = doc.addPage([420, 595]);
    page.drawRectangle({ x: 0, y: 0, width: 420, height: 595, color: rgb(0.98, 0.96, 0.91) });
    page.drawText(i === 1 ? title : `${title} — page ${i}`, {
      x: 40, y: 520, size: i === 1 ? 20 : 13, font, color: rgb(0.05, 0.25, 0.24), maxWidth: 340,
    });
    if (i === 1) page.drawText(`by ${author}`, { x: 40, y: 488, size: 12, font: body, color: rgb(0.35, 0.35, 0.35) });
    page.drawText(
      i === 1
        ? 'KitabOS demo book. This is generated sample content\nfor local Phase 1 testing only.'
        : `Sample chapter text for page ${i}. The free preview\nonly includes the first pages of this book.`,
      { x: 40, y: 440, size: 11, font: body, color: rgb(0.2, 0.2, 0.2), lineHeight: 16 },
    );
    page.drawText(String(i), { x: 205, y: 36, size: 10, font: body, color: rgb(0.5, 0.5, 0.5) });
  }
  return doc.save();
}
