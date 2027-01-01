import { strFromU8, unzipSync } from 'fflate';

type FileRow = { line: number; cells: string[] };

const maxColumns = 256;
const maxRows = 2020; // Allow a heading and introductory rows before the data.
const maxExpandedBytes = 32 * 1024 * 1024;
const invalidFile = '文件无法解析，请检查格式或重新导出';
const workbookPart =
  /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/;

class ImportFileError extends Error {}

export async function readEnvironmentFile(file: File): Promise<FileRow[]> {
  if (!/\.(xlsx|csv|tsv|txt)$/i.test(file.name)) {
    throw new ImportFileError('请选择 XLSX、CSV、TSV 或 TXT 文件');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new ImportFileError('文件大小不能超过 10 MB');
  }
  if (!file.size) throw new ImportFileError('文件中没有可读取的数据');

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const rows = /\.xlsx$/i.test(file.name)
      ? readWorkbook(bytes)
      : readText(decodeText(bytes), /\.txt$/i.test(file.name));
    if (!rows.length) throw new ImportFileError('文件中没有可读取的数据');
    return rows;
  } catch (error) {
    if (error instanceof ImportFileError) throw error;
    throw new ImportFileError(invalidFile);
  }
}

function addRow(rows: FileRow[], line: number, cells: string[]) {
  if (!cells.some((cell) => cell.trim())) return;
  if (rows.length >= maxRows) {
    throw new ImportFileError('一次最多导入 2000 条环境，请拆分文件');
  }
  rows.push({ line, cells });
}

function decodeText(bytes: Uint8Array) {
  const bom = bytes[0] * 256 + bytes[1];
  if (bom === 0xfffe || bom === 0xfeff) {
    return new TextDecoder(bom === 0xfffe ? 'utf-16le' : 'utf-16be', {
      fatal: true,
    }).decode(bytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
  }
}

function delimiterFor(text: string) {
  const lines = text
    .slice(0, 65536)
    .replace(/"(?:[^"]|"")*"/g, '')
    .split(/\r\n?|\n/, 12);

  // Separators recur in the same number of columns, unlike punctuation in notes.
  let delimiter = ',';
  let best = 0;
  for (const candidate of ['\t', ',', ';', '|']) {
    const counts = new Map<number, number>();
    for (const line of lines) {
      const count = line.split(candidate, maxColumns + 1).length - 1;
      if (!count) continue;
      const frequency = (counts.get(count) ?? 0) + 1;
      counts.set(count, frequency);
      if (frequency > best) {
        best = frequency;
        delimiter = candidate;
      }
    }
  }
  return delimiter;
}

function readText(text: string, txt: boolean) {
  if (text.includes('\0')) throw new ImportFileError(invalidFile);
  if (
    txt &&
    /^\s*(?:[a-z_][\w-]*\s*=|\*{6,}|#)/i.test(text) &&
    /^[ \t]*(?:acc_id|id|name|proxytype|tab|platform)\s*=/im.test(text) &&
    !/^sep=/i.test(text)
  ) {
    return readAdsText(text);
  }
  const separator = text.match(/^sep=([\t,;|])(?:\r\n?|\n)/i);
  const delimiter = separator?.[1] ?? delimiterFor(text);
  const rows: FileRow[] = [];
  let line = separator ? 2 : 1;
  let firstLine = line;
  let cells: string[] = [];
  let start = separator?.[0].length ?? 0;
  let quoted = false;
  let closed = false;

  for (let i = start; i <= text.length; i++) {
    const char = text[i];
    const newline = char === '\n' || char === '\r';
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else if (newline) {
        if (char === '\r' && text[i + 1] === '\n') i++;
        line++;
      }
      continue;
    }
    if (char === '"' && i === start) {
      quoted = true;
      continue;
    }
    if (i < text.length && char !== delimiter && !newline) {
      if (closed) throw new ImportFileError(invalidFile);
      continue;
    }
    if (cells.length >= maxColumns) {
      throw new ImportFileError('文件列数超过 256 列');
    }
    cells.push(
      closed
        ? text.slice(start + 1, i - 1).replaceAll('""', '"')
        : text.slice(start, i),
    );
    closed = false;
    if (char !== delimiter) {
      addRow(rows, firstLine, cells);
      cells = [];
      if (char === '\r' && text[i + 1] === '\n') i++;
      firstLine = ++line;
    }
    start = i + 1;
  }
  if (quoted) throw new ImportFileError(invalidFile);
  return rows;
}

// AdsPower's text template uses one key=value per line and stars between profiles.
function readAdsText(text: string) {
  const header = [
    'acc_id',
    'id',
    'name',
    'group',
    'remark',
    'tab',
    'platform',
    'proxytype',
    'proxy',
    'proxyid',
    'ua',
    'resolution',
  ];
  const rows: FileRow[] = [{ line: 0, cells: header }];
  const values = new Map<string, string>();
  let start = 0;
  function finish() {
    if (values.size) {
      addRow(
        rows,
        start,
        header.map((field) => values.get(field) ?? ''),
      );
      values.clear();
    }
    start = 0;
  }
  let line = 0;
  for (const raw of text.split(/\r\n?|\n/)) {
    line++;
    const entry = raw.trim();
    if (/^\*{6,}$/.test(entry)) {
      finish();
      continue;
    }
    if (!entry || entry.startsWith('#')) continue;
    const at = entry.indexOf('=');
    if (at <= 0) throw new ImportFileError(invalidFile);
    start ||= line;
    const key = entry.slice(0, at).trim().toLowerCase();
    if (!header.includes(key)) continue;
    if (values.has(key)) {
      throw new ImportFileError('请用至少六个星号分隔 TXT 中的不同环境');
    }
    values.set(key, entry.slice(at + 1).trim());
  }
  finish();
  return rows;
}

function elements(node: Document | Element, name: string) {
  return node.getElementsByTagNameNS('*', name);
}

function stringValue(node: Element) {
  return Array.from(elements(node, 't'), (part) => part.textContent).join('');
}

function readWorkbook(bytes: Uint8Array) {
  let expanded = 0;
  const parts = unzipSync(bytes, {
    filter({ name, originalSize, size }) {
      if (!workbookPart.test(name)) return false;
      expanded += Math.max(size, originalSize);
      if (expanded > maxExpandedBytes) {
        throw new ImportFileError('工作簿内容过大，请拆分文件');
      }
      return true;
    },
  });
  function xml(path: string) {
    if (!parts[path]) throw new ImportFileError(invalidFile);
    const source = strFromU8(parts[path]);
    if (source.includes('<!DOCTYPE')) throw new ImportFileError(invalidFile);
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (elements(doc, 'parsererror').length) {
      throw new ImportFileError(invalidFile);
    }
    return doc;
  }

  const workbook = xml('xl/workbook.xml');
  const rels = xml('xl/_rels/workbook.xml.rels');
  const targets = new Map(
    Array.from(
      elements(rels, 'Relationship'),
      (rel) => [rel.getAttribute('Id'), rel.getAttribute('Target')] as const,
    ),
  );
  const shared = parts['xl/sharedStrings.xml']
    ? Array.from(elements(xml('xl/sharedStrings.xml'), 'si'), stringValue)
    : [];
  for (const sheet of elements(workbook, 'sheet')) {
    const state = sheet.getAttribute('state');
    if (state === 'hidden' || state === 'veryHidden') continue;
    const id =
      sheet.getAttribute('r:id') ??
      sheet.getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id',
      );
    const target = targets.get(id)?.replace(/^\/?(xl\/)?/, '');
    if (!target?.startsWith('worksheets/')) continue;
    const rows = readSheet(xml(`xl/${target}`), shared);
    if (rows.length) return rows;
  }
  return [];
}

function readSheet(sheet: Document, shared: string[]) {
  const rows: FileRow[] = [];
  let line = 0;
  let length = 0;
  for (const row of elements(sheet, 'row')) {
    const cells: string[] = [];
    const nextLine = Number(row.getAttribute('r') ?? line + 1);
    if (!Number.isSafeInteger(nextLine) || nextLine <= line) {
      throw new ImportFileError(invalidFile);
    }
    line = nextLine;
    for (const cell of elements(row, 'c')) {
      const ref = cell.getAttribute('r');
      let column = cells.length;
      if (ref) {
        const letters = ref.match(/^([A-Z]+)\d+$/)?.[1];
        if (!letters) throw new ImportFileError(invalidFile);
        column = 0;
        for (const letter of letters) {
          column = column * 26 + letter.charCodeAt(0) - 64;
        }
        column--;
      }
      if (column >= maxColumns) {
        throw new ImportFileError('文件列数超过 256 列');
      }
      if (column < cells.length) throw new ImportFileError(invalidFile);
      while (cells.length < column) cells.push('');
      const type = cell.getAttribute('t');
      let value = elements(cell, 'v')[0]?.textContent ?? '';
      if (elements(cell, 'f').length || type === 'e') {
        value = '';
      } else if (type === 'inlineStr') {
        value = stringValue(cell);
      } else if (type === 's' && value) {
        const index = Number(value);
        if (shared[index] === undefined) throw new ImportFileError(invalidFile);
        value = shared[index];
      }
      length += value.length;
      if (length > maxExpandedBytes) {
        throw new ImportFileError('工作簿内容过大，请拆分文件');
      }
      cells.push(value);
    }
    addRow(rows, line, cells);
  }
  return rows;
}
