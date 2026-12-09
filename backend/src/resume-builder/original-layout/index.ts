import { BadRequestException } from '@nestjs/common';
import { extractDocxLayout } from './docx-layout';
import { extractPdfLayout } from './pdf-layout';
import { OriginalLayout } from './original-layout.types';

export * from './original-layout.types';
export { layoutTemplate, reproducibility } from './layout-template';

/** Reads the layout of an uploaded résumé. Only PDF and DOCX can be read. */
export async function readOriginalLayout(file: { filename: string; bytes: Buffer }): Promise<OriginalLayout> {
  const name = file.filename.toLowerCase();
  if (name.endsWith('.pdf')) return extractPdfLayout(file.bytes);
  if (name.endsWith('.docx')) return extractDocxLayout(file.bytes);
  throw new BadRequestException('Keep my layout needs the original as a PDF or DOCX file.');
}
