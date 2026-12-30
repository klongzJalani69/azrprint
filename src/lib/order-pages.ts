import type { Readable } from "node:stream";
import JSZip from "jszip";
import type { OrderType } from "./types";

/** Page counts as the order form sends them and src/lib/pricing.ts reads them. */
export type PageCounts = {
  pages: number;
  documentPages: number;
  photoPages: number;
};

/** What the server could count in an uploaded file. */
export type ServerPageCount = {
  /** Pages counted on the server, or null when the file can't be counted here. */
  pages: number | null;
  /** Where the count came from (or why there is none), for the order note. */
  source: string;
};

const PDF_TIMEOUT_MS = 15_000;
const MAX_APP_XML_BYTES = 64 * 1024;

/**
 * Counts the pages of an uploaded order file on the server. The file type is
 * taken from its bytes, not its name or MIME type, so a renamed PDF is still
 * counted as a PDF.
 */
export async function countPagesOnServer(data: Buffer): Promise<ServerPageCount> {
  const head = data.subarray(0, 1024).toString("latin1");

  if (head.includes("%PDF-")) {
    try {
      return { pages: await countPdfPages(data), source: "PDF" };
    } catch {
      return { pages: null, source: "the PDF could not be read" };
    }
  }
  if (head.startsWith("PK\x03\x04")) {
    try {
      return await countDocxPages(data);
    } catch {
      return { pages: null, source: "the Word file could not be read" };
    }
  }
  if (head.startsWith("\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1")) {
    return { pages: null, source: "Word .doc file" };
  }
  if (isImage(head)) {
    return { pages: 1, source: "image" };
  }
  return { pages: null, source: "unrecognised file type" };
}

/**
 * Picks the page counts to charge for. The server count wins when it is higher
 * than the browser's. The browser's text/photo split is kept for the pages it
 * covers, and any extra pages are charged at the document rate.
 */
export function resolvePageCounts(
  client: PageCounts,
  server: ServerPageCount,
  type: OrderType
): PageCounts & { note: string | null } {
  const split = client.documentPages + client.photoPages;
  // The total src/lib/pricing.ts charges: the split when there is one, else `pages`.
  const clientTotal = split > 0 ? split : client.pages;
  const asSent = {
    pages: clientTotal,
    documentPages: client.documentPages,
    photoPages: client.photoPages,
  };

  if (server.pages === null) {
    return {
      ...asSent,
      note: `Pages not verified (${server.source}); used the ${clientTotal} sent by the browser`,
    };
  }

  const counted = `Server counted ${server.pages} page(s) (${server.source}), browser sent ${clientTotal}`;
  if (server.pages <= clientTotal) {
    return {
      ...asSent,
      note: server.pages < clientTotal ? `${counted}; kept ${clientTotal}` : null,
    };
  }

  const extra = server.pages - clientTotal;
  return {
    pages: server.pages,
    documentPages: server.pages - client.photoPages,
    photoPages: client.photoPages,
    note:
      type === "document"
        ? `${counted}; ${extra} extra charged at the document rate`
        : counted,
  };
}

function isImage(head: string): boolean {
  return (
    head.startsWith("\xFF\xD8\xFF") || // JPEG
    head.startsWith("\x89PNG\r\n\x1A\n") ||
    head.startsWith("GIF87a") ||
    head.startsWith("GIF89a") ||
    (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP")
  );
}

async function countPdfPages(data: Buffer): Promise<number> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // pdf.js takes over (detaches) the array it is given, so hand it a copy.
  const task = getDocument({ data: new Uint8Array(data), verbosity: 0 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("PDF took too long to read")), PDF_TIMEOUT_MS);
    });
    const doc = await Promise.race([task.promise, timeout]);
    return doc.numPages;
  } finally {
    clearTimeout(timer);
    await task.destroy();
  }
}

/** Word saves the page count it last laid out in docProps/app.xml. */
async function countDocxPages(data: Buffer): Promise<ServerPageCount> {
  const zip = await JSZip.loadAsync(data);
  if (!zip.file("word/document.xml")) {
    return { pages: null, source: "ZIP file that isn't a Word document" };
  }
  const appXml = zip.file("docProps/app.xml");
  const xml = appXml ? await readZipText(appXml, MAX_APP_XML_BYTES) : "";
  const pages = Number(/<(?:\w+:)?Pages>\s*(\d+)\s*</.exec(xml)?.[1] ?? 0);
  return pages > 0
    ? { pages, source: "Word page count" }
    : { pages: null, source: "Word file has no saved page count" };
}

/** Reads a ZIP entry as text, giving up past `maxBytes` so a ZIP bomb can't fill memory. */
function readZipText(entry: JSZip.JSZipObject, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const stream = entry.nodeStream("nodebuffer") as Readable;
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        stream.destroy();
        reject(new Error("ZIP entry too large"));
        return;
      }
      chunks.push(chunk);
    });
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stream.on("error", reject);
  });
}
