/*
 * Words and figures — the text out of a Word .docx file.
 *
 * A .docx is a ZIP of XML parts. This file reads the ZIP itself and turns WordprocessingML into the plain text the
 * checker reads: one line per paragraph, one tab-separated line per table row. It has no dependencies so it runs
 * the same in Node and in the browser: the caller passes the raw-deflate decompressor (the page has
 * DecompressionStream, the command line has zlib), and the XML is read by a small tag scanner instead of a DOM.
 *
 * UMD: module.exports under Node, self.WF.docx in a browser. Needs no other module.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WF = root.WF || {};
    root.WF.docx = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Errors
  // ---------------------------------------------------------------------------

  // Bad input is answered with { ok: false, error }, never an exception. Inside, a Fail is thrown to unwind from
  // deep in the reader and is turned back into that answer at the top; anything else that is thrown is a real bug
  // or a programmer error and is let through.
  function Fail(code) {
    this.code = code;
  }

  function fail(code) {
    throw new Fail(code);
  }

  // ---------------------------------------------------------------------------
  // ZIP
  // ---------------------------------------------------------------------------

  // The most we unpack for the parts we read. The document part of a 300-page contract is a few MB; past this it is
  // a zip bomb or not a contract, and we would rather refuse than hang the page.
  const MAX_UNPACKED = 40 * 1024 * 1024;

  const SIG_EOCD = 0x06054b50;
  const SIG_CENTRAL = 0x02014b50;
  const SIG_LOCAL = 0x04034b50;
  const EOCD_SIZE = 22;
  const CENTRAL_SIZE = 46;
  const LOCAL_SIZE = 30;
  const MAX_COMMENT = 0xffff;
  // ZIP64 archives put 0xFFFF / 0xFFFFFFFF in the classic fields and the real values elsewhere.
  const FULL16 = 0xffff;
  const FULL32 = 0xffffffff;
  // General-purpose flag bits 0 (encrypted) and 6 (strong encryption).
  const FLAG_ENCRYPTED = 0x0041;

  const PART_DOCUMENT = 'word/document.xml';
  const PART_FOOTNOTES = 'word/footnotes.xml';
  const PART_ENDNOTES = 'word/endnotes.xml';

  // A password-protected Word file is not a ZIP at all: Word wraps the encrypted package in an OLE compound file,
  // the same container an old .doc uses. The stream name tells the two apart.
  const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  const ENCRYPTED_PACKAGE = utf16le('EncryptedPackage');

  function utf16le(s) {
    const out = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) out[i * 2] = s.charCodeAt(i);
    return out;
  }

  function u16(b, i) {
    return b[i] | (b[i + 1] << 8);
  }

  function u32(b, i) {
    return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
  }

  // ArrayBuffer.isView and the tag test accept buffers from another realm (an iframe, a worker, a Node vm), where
  // instanceof would say no.
  function asBytes(value, what) {
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const tag = Object.prototype.toString.call(value);
    if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]') return new Uint8Array(value);
    throw new TypeError(what + ' must be an ArrayBuffer or a Uint8Array');
  }

  function indexOfBytes(b, needle) {
    const last = b.length - needle.length;
    outer: for (let i = 0; i <= last; i++) {
      for (let k = 0; k < needle.length; k++) if (b[i + k] !== needle[k]) continue outer;
      return i;
    }
    return -1;
  }

  function isCompoundFile(b) {
    if (b.length < 512) return false;
    for (let i = 0; i < CFB_MAGIC.length; i++) if (b[i] !== CFB_MAGIC[i]) return false;
    return true;
  }

  // The end record sits in the last 22 bytes plus up to 64 KB of archive comment. Searching backwards finds the
  // real one before any look-alike bytes inside the comment; the length test rejects a look-alike whose claimed
  // comment would run past the end of the file.
  function findEndRecord(b) {
    const stop = Math.max(0, b.length - EOCD_SIZE - MAX_COMMENT);
    for (let i = b.length - EOCD_SIZE; i >= stop; i--) {
      if (u32(b, i) === SIG_EOCD && i + EOCD_SIZE + u16(b, i + 20) <= b.length) return i;
    }
    return -1;
  }

  const nameDecoder = new TextDecoder('utf-8');

  // OPC part names compare without regard to ASCII case, and some broken writers use backslashes or a leading
  // slash; all three still mean the same part to Word.
  function partName(bytes) {
    return nameDecoder.decode(bytes).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  }

  function centralDirectory(b) {
    // Settled before looking for a ZIP end record, which encrypted bytes could imitate by chance.
    if (isCompoundFile(b)) fail(indexOfBytes(b, ENCRYPTED_PACKAGE) >= 0 ? 'ENCRYPTED' : 'NOT_A_ZIP');
    const end = findEndRecord(b);
    if (end < 0) fail('NOT_A_ZIP');
    const disk = u16(b, end + 4);
    const cdDisk = u16(b, end + 6);
    const cdSize = u32(b, end + 12);
    const cdOffset = u32(b, end + 16);
    if (disk === FULL16 || cdDisk === FULL16 || cdSize === FULL32 || cdOffset === FULL32) fail('UNSUPPORTED_ZIP');
    // A split archive: the rest of it is in other files we do not have.
    if (disk !== 0 || cdDisk !== 0) fail('UNSUPPORTED_ZIP');
    const cdEnd = cdOffset + cdSize;
    if (cdEnd > end) fail('NOT_A_ZIP');

    const entries = new Map();
    let p = cdOffset;
    while (p < cdEnd) {
      if (p + CENTRAL_SIZE > cdEnd || u32(b, p) !== SIG_CENTRAL) fail('NOT_A_ZIP');
      const nameLen = u16(b, p + 28);
      const next = p + CENTRAL_SIZE + nameLen + u16(b, p + 30) + u16(b, p + 32);
      if (next > cdEnd) fail('NOT_A_ZIP');
      const name = partName(b.subarray(p + CENTRAL_SIZE, p + CENTRAL_SIZE + nameLen));
      if (!entries.has(name)) {
        entries.set(name, {
          flags: u16(b, p + 8),
          method: u16(b, p + 10),
          packed: u32(b, p + 20),
          size: u32(b, p + 24),
          disk: u16(b, p + 34),
          offset: u32(b, p + 42)
        });
      }
      p = next;
    }
    return entries;
  }

  // Only the parts we read are held to these rules: a picture packed with an exotic method does not stop us from
  // reading the text.
  function checkEntry(e) {
    if (e.flags & FLAG_ENCRYPTED) fail('ENCRYPTED');
    if (e.packed === FULL32 || e.size === FULL32 || e.offset === FULL32 || e.disk === FULL16) fail('UNSUPPORTED_ZIP');
    if (e.method !== 0 && e.method !== 8) fail('UNSUPPORTED_ZIP');
  }

  // The local header's name and extra field can differ in length from the central directory's copy, so the data
  // offset is read from the local header itself. Sizes come from the central directory, which is right even when
  // the local header defers them to a data descriptor.
  async function readEntry(b, e, inflateRaw, budget) {
    const at = e.offset;
    if (at + LOCAL_SIZE > b.length || u32(b, at) !== SIG_LOCAL) fail('NOT_A_ZIP');
    const start = at + LOCAL_SIZE + u16(b, at + 26) + u16(b, at + 28);
    const end = start + e.packed;
    if (end > b.length) fail('NOT_A_ZIP');
    let out = b.subarray(start, end);
    if (e.method === 8) {
      let inflated;
      try {
        // The bytes still allowed go along, so an inflater that can stop early (zlib's maxOutputLength) refuses a
        // part whose header lies about its size before it has unpacked all of it.
        inflated = await inflateRaw(out, Math.max(budget.left, 0));
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || err.code === 'TOO_LARGE' || err instanceof RangeError)) fail('TOO_LARGE');
        // zlib throws an Error and DecompressionStream a TypeError on damaged data; either way the file is broken.
        fail('NOT_A_ZIP');
      }
      out = asBytes(inflated, 'the result of inflateRaw');
    }
    budget.left -= out.length;
    if (budget.left < 0) fail('TOO_LARGE');
    return out;
  }

  // Word writes UTF-8; UTF-16 is legal XML and costs four lines to accept.
  function decodeXml(u8) {
    let encoding = 'utf-8';
    if (u8.length >= 2) {
      const a = u8[0];
      const z = u8[1];
      if ((a === 0xff && z === 0xfe) || (a === 0x3c && z === 0x00)) encoding = 'utf-16le';
      else if ((a === 0xfe && z === 0xff) || (a === 0x00 && z === 0x3c)) encoding = 'utf-16be';
    }
    return new TextDecoder(encoding).decode(u8);
  }

  async function unpack(b, inflateRaw) {
    const entries = centralDirectory(b);
    const doc = entries.get(PART_DOCUMENT);
    if (!doc) fail('NOT_A_DOCX');
    const parts = [doc, entries.get(PART_FOOTNOTES), entries.get(PART_ENDNOTES)];
    // Refuse on the sizes the archive declares before unpacking anything; the budget then holds the real sizes to
    // the same limit, in case the declared ones lied.
    let declared = 0;
    for (const e of parts) {
      if (!e) continue;
      checkEntry(e);
      declared += e.size;
    }
    if (declared > MAX_UNPACKED) fail('TOO_LARGE');
    const budget = { left: MAX_UNPACKED };
    const xml = [];
    for (const e of parts) xml.push(e ? decodeXml(await readEntry(b, e, inflateRaw, budget)) : null);
    return assemble(xml[0], xml[1], xml[2]);
  }

  // ---------------------------------------------------------------------------
  // XML scanner
  // ---------------------------------------------------------------------------

  const W_NAMESPACES = [
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main', // transitional, what Word writes
    'http://purl.oclc.org/ooxml/wordprocessingml/main' // strict
  ];
  const MC_NAMESPACE = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

  // Word's own limit is 63 columns. A larger span or offset is damage, and honouring it would build huge lines.
  const MAX_GRID = 63;

  // Old values kept by tracked formatting changes. Their w:gridSpan or w:gridBefore must not be taken for the
  // current one.
  const PROPERTY_HISTORY = new Set([
    'w:rPrChange', 'w:pPrChange', 'w:sectPrChange', 'w:tblPrChange', 'w:tblPrExChange', 'w:trPrChange',
    'w:tcPrChange', 'w:tblGridChange', 'w:numberingChange'
  ]);

  const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  const ENTITY = /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(lt|gt|amp|quot|apos));/g;
  const NAMED_ENTITY = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  const NON_BLANK = /\S/;

  function isXmlChar(c) {
    return c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) ||
      (c >= 0x10000 && c <= 0x10ffff);
  }

  // OOXML has no DTD, so the five XML entities and character references are all there is. Anything else is left
  // as written rather than guessed at.
  function decodeEntities(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(ENTITY, (m, hex, dec, named) => {
      if (named) return NAMED_ENTITY[named];
      const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
      return isXmlChar(code) ? String.fromCodePoint(code) : m;
    });
  }

  function attributes(text) {
    const out = [];
    ATTRIBUTE.lastIndex = 0;
    let m;
    while ((m = ATTRIBUTE.exec(text)) !== null) out.push([m[1], decodeEntities(m[2] !== undefined ? m[2] : m[3])]);
    return out;
  }

  // Matched on the local name: the few attributes we read (w:val, w:type) are unambiguous on their elements.
  function attribute(text, local) {
    for (const [key, value] of attributes(text)) {
      if (key.slice(key.indexOf(':') + 1) === local) return value;
    }
    return null;
  }

  // The prefix is the author's choice: Word writes w:, a script that round-trips the XML may write ns0: or a default
  // namespace. The root's declarations say which prefixes mean WordprocessingML and markup compatibility; names are
  // then rewritten to w: and mc:. An undeclared prefix is taken as written, so the conventional w: and mc: still
  // work in a fragment that declares nothing.
  function prefixMap(rootAttributes) {
    const map = new Map();
    for (const [key, uri] of attributes(rootAttributes)) {
      if (key !== 'xmlns' && key.slice(0, 6) !== 'xmlns:') continue;
      const prefix = key === 'xmlns' ? '' : key.slice(6);
      map.set(prefix, W_NAMESPACES.indexOf(uri) >= 0 ? 'w' : uri === MC_NAMESPACE ? 'mc' : null);
    }
    return map;
  }

  // Attribute values may hold a '>' legally, so quotes are stepped over.
  function tagEnd(xml, i) {
    const n = xml.length;
    for (let j = i; j < n; j++) {
      const c = xml.charCodeAt(j);
      if (c === 62) return j;
      if (c === 34 || c === 39) {
        j = xml.indexOf(c === 34 ? '"' : "'", j + 1);
        if (j < 0) return -1;
      }
    }
    return -1;
  }

  function nameEnd(xml, i, limit) {
    while (i < limit) {
      const c = xml.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 47) break;
      i++;
    }
    return i;
  }

  function gridValue(value, min) {
    const k = parseInt(value, 10);
    return k >= min ? Math.min(k, MAX_GRID) : min;
  }

  function newFlags() {
    return { notes: false, deleted: false, textbox: false, hidden: false };
  }

  // Reads one part into a tree of blocks. A container ('box': the part itself, a table cell, a text box) holds
  // paragraphs ('p'), tables ('tbl') and loose text boxes. A paragraph keeps the text boxes anchored in it in
  // `floats`, so their text can follow the paragraph instead of breaking into the middle of it.
  //
  // The scanner keeps one stack per kind of thing that can be open, and a stack of open element names so that a
  // closing tag needs no parsing. Word's XML is well formed; on XML that is not, the scanner stops at the damage or
  // gives odd text, but it does not throw.
  function scan(xml, flags) {
    const root = { type: 'box', blocks: [] };
    const containers = [root];
    const paras = [];
    const tables = [];
    const rows = [];
    const cells = [];
    const choiceTaken = []; // one entry per open mc:AlternateContent
    const open = [];
    const canonical = new Map();
    let prefixes = null;
    let inText = false;
    let boxDepth = 0;
    let skipNest = 0; // > 0 while inside an element we leave out
    let skipIsDeletion = false;
    let runHidden = false; // the open run is formatted as hidden text (w:vanish), which Word does not show

    const last = (stack) => stack[stack.length - 1];

    function nameOf(qname) {
      let name = canonical.get(qname);
      if (name === undefined) {
        const colon = qname.indexOf(':');
        const known = prefixes.get(colon < 0 ? '' : qname.slice(0, colon));
        if (known === undefined) name = qname;
        else if (known === null) name = '~' + qname; // bound to some other namespace: matches nothing we know
        else name = known + ':' + qname.slice(colon + 1);
        canonical.set(qname, name);
      }
      return name;
    }

    function addText(s) {
      const p = last(paras);
      if (!p) return;
      if (runHidden) {
        if (NON_BLANK.test(s)) flags.hidden = true;
        return;
      }
      // A line break inside w:t would split one paragraph into two units for the checker.
      if (s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0) s = s.replace(/\r\n?|\n/g, ' ');
      p.parts.push(s);
      if (boxDepth > 0 && !flags.textbox && NON_BLANK.test(s)) flags.textbox = true;
    }

    function finish(p) {
      p.text = p.parts.join('');
      p.parts = null;
    }

    function skip(selfClosing, isDeletion) {
      if (selfClosing) return;
      skipNest = 1;
      skipIsDeletion = isDeletion;
    }

    // Returns true when the element's content is to be read, so the caller records it as open.
    function openElement(name, attrText, selfClosing) {
      const parent = open.length ? open[open.length - 1] : '';
      switch (name) {
        case 'w:p': {
          const p = { type: 'p', parts: [], text: '', floats: [] };
          last(containers).blocks.push(p);
          if (!selfClosing) paras.push(p);
          return true;
        }
        case 'w:r':
          runHidden = false;
          return true;
        case 'w:vanish': {
          // In a run's own properties; in a paragraph's run properties it hides only the paragraph mark.
          const v = attribute(attrText, 'val');
          if (parent === 'w:rPr' && open[open.length - 2] === 'w:r' && !(v === '0' || v === 'false' || v === 'off')) runHidden = true;
          return true;
        }
        case 'w:t':
          // Only text in a run is shown by Word.
          if (parent === 'w:r' && !selfClosing) inText = true;
          return true;
        case 'w:tab':
        case 'w:ptab':
          // A w:tab under w:tabs in the paragraph properties is a tab stop, not a tab.
          if (parent === 'w:r') addText('\t');
          return true;
        case 'w:br':
        case 'w:cr':
          if (parent === 'w:r') addText(' ');
          return true;
        case 'w:noBreakHyphen':
          if (parent === 'w:r') addText('-');
          return true;
        case 'w:tbl': {
          const t = { type: 'tbl', rows: [] };
          last(containers).blocks.push(t);
          if (!selfClosing) tables.push(t);
          return true;
        }
        case 'w:tr': {
          const r = { cells: [], before: 0, after: 0, deleted: false };
          if (tables.length) last(tables).rows.push(r);
          if (!selfClosing) rows.push(r);
          return true;
        }
        case 'w:tc': {
          const c = { type: 'box', blocks: [], span: 1 };
          if (rows.length) last(rows).cells.push(c);
          if (!selfClosing) {
            cells.push(c);
            containers.push(c);
          }
          return true;
        }
        case 'w:gridSpan':
          if (parent === 'w:tcPr' && cells.length) last(cells).span = gridValue(attribute(attrText, 'val'), 1);
          return true;
        case 'w:gridBefore':
          if (parent === 'w:trPr' && rows.length) last(rows).before = gridValue(attribute(attrText, 'val'), 0);
          return true;
        case 'w:gridAfter':
          if (parent === 'w:trPr' && rows.length) last(rows).after = gridValue(attribute(attrText, 'val'), 0);
          return true;
        case 'w:txbxContent': {
          const box = { type: 'box', blocks: [] };
          if (paras.length) last(paras).floats.push(box);
          else last(containers).blocks.push(box);
          if (!selfClosing) {
            containers.push(box);
            boxDepth++;
          }
          return true;
        }
        case 'w:footnote':
        case 'w:endnote': {
          // The separator lines Word draws above the notes are notes too, with a type; real notes have none.
          const type = attribute(attrText, 'type');
          if (type && type !== 'normal') {
            skip(selfClosing, false);
            return false;
          }
          return true;
        }
        case 'w:del':
          // Under w:trPr it marks a deleted row; elsewhere it wraps deleted runs. Either way its content goes.
          if (parent === 'w:trPr' && rows.length) {
            last(rows).deleted = true;
            flags.deleted = true;
          }
          skip(selfClosing, true);
          return false;
        case 'w:moveFrom':
          skip(selfClosing, true);
          return false;
        case 'w:delText':
          if (!selfClosing) flags.deleted = true;
          skip(selfClosing, false);
          return false;
        case 'w:instrText':
        case 'w:delInstrText':
          // Field codes; the field's result follows in ordinary runs and is kept.
          skip(selfClosing, false);
          return false;
        case 'mc:AlternateContent':
          if (!selfClosing) choiceTaken.push(false);
          return true;
        case 'mc:Choice':
          // The same content is often given twice, for newer and older readers. Keep the first choice only.
          if (!choiceTaken.length || last(choiceTaken)) {
            skip(selfClosing, false);
            return false;
          }
          choiceTaken[choiceTaken.length - 1] = true;
          return true;
        case 'mc:Fallback':
          skip(selfClosing, false);
          return false;
        default:
          if (PROPERTY_HISTORY.has(name)) {
            skip(selfClosing, false);
            return false;
          }
          return true;
      }
    }

    function closeElement(name) {
      switch (name) {
        case 'w:p': {
          const p = paras.pop();
          if (p) finish(p);
          break;
        }
        case 'w:t':
          inText = false;
          break;
        case 'w:r':
          runHidden = false;
          break;
        case 'w:tbl':
          tables.pop();
          break;
        case 'w:tr':
          rows.pop();
          break;
        case 'w:tc':
          cells.pop();
          if (containers.length > 1) containers.pop();
          break;
        case 'w:txbxContent':
          if (containers.length > 1) containers.pop();
          boxDepth--;
          break;
        case 'mc:AlternateContent':
          choiceTaken.pop();
          break;
      }
    }

    const n = xml.length;
    let pos = 0;
    while (pos < n) {
      const lt = xml.indexOf('<', pos);
      // Text between tags matters only inside w:t; elsewhere it is indentation.
      if (inText && skipNest === 0) {
        const stop = lt < 0 ? n : lt;
        if (stop > pos) addText(decodeEntities(xml.slice(pos, stop)));
      }
      if (lt < 0) break;
      const kind = xml.charCodeAt(lt + 1);

      if (kind === 47) { // '</'
        const gt = xml.indexOf('>', lt);
        if (gt < 0) break;
        pos = gt + 1;
        if (skipNest > 0) skipNest--;
        else closeElement(open.pop());
        continue;
      }
      if (kind === 63) { // '<?'
        const end = xml.indexOf('?>', lt + 2);
        if (end < 0) break;
        pos = end + 2;
        continue;
      }
      if (kind === 33) { // '<!'
        if (xml.startsWith('<![CDATA[', lt)) {
          const end = xml.indexOf(']]>', lt + 9);
          if (end < 0) break;
          if (inText && skipNest === 0) addText(xml.slice(lt + 9, end));
          pos = end + 3;
        } else if (xml.startsWith('<!--', lt)) {
          const end = xml.indexOf('-->', lt + 4);
          if (end < 0) break;
          pos = end + 3;
        } else {
          // A DOCTYPE. OOXML forbids one; skipping it, and never expanding entities, keeps entity bombs harmless.
          const gt = xml.indexOf('>', lt);
          if (gt < 0) break;
          pos = gt + 1;
        }
        continue;
      }

      const gt = tagEnd(xml, lt + 1);
      if (gt < 0) break;
      pos = gt + 1;
      const selfClosing = xml.charCodeAt(gt - 1) === 47;
      if (skipNest > 0) {
        if (!selfClosing) skipNest++;
        if (skipIsDeletion) flags.deleted = true;
        continue;
      }
      const ne = nameEnd(xml, lt + 1, gt);
      const attrText = xml.slice(ne, selfClosing ? gt - 1 : gt);
      if (prefixes === null) prefixes = prefixMap(attrText);
      const name = nameOf(xml.slice(lt + 1, ne));
      if (openElement(name, attrText, selfClosing) && !selfClosing) open.push(name);
    }

    for (const p of paras) finish(p);
    return root;
  }

  // ---------------------------------------------------------------------------
  // Blocks to lines
  // ---------------------------------------------------------------------------

  // Both walks use an explicit stack: nesting depth comes from the file, and a hostile file must not be able to
  // overflow the call stack.

  // A cell's content on one line: its paragraphs, text boxes and nested tables, joined by spaces, tabs flattened so
  // the row's own tabs stay the only column breaks.
  function cellText(cell) {
    const pieces = [];
    const stack = [{ list: cell.blocks, i: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.i === frame.list.length) {
        stack.pop();
        continue;
      }
      const node = frame.list[frame.i++];
      if (node.type === 'p') {
        if (NON_BLANK.test(node.text)) pieces.push(node.text.replace(/\t/g, ' '));
        if (node.floats.length) stack.push({ list: node.floats, i: 0 });
      } else if (node.type === 'box') {
        stack.push({ list: node.blocks, i: 0 });
      } else {
        const nested = [];
        for (const row of node.rows) if (!row.deleted) for (const c of row.cells) nested.push(c);
        stack.push({ list: nested, i: 0 });
      }
    }
    return pieces.join(' ');
  }

  // A merged cell is followed by empty cells for the columns it covers, and a row that starts or ends short of the
  // grid is padded, so a figure always sits at the same tab position as the figures above it.
  function rowLine(row) {
    const out = [];
    for (let k = 0; k < row.before; k++) out.push('');
    for (const cell of row.cells) {
      out.push(cellText(cell));
      for (let k = 1; k < cell.span; k++) out.push('');
    }
    for (let k = 0; k < row.after; k++) out.push('');
    return out.join('\t');
  }

  function writeLines(root, out) {
    const counts = { paragraphs: 0, tables: 0 };
    const stack = [{ list: root.blocks, i: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.i === frame.list.length) {
        stack.pop();
        continue;
      }
      const node = frame.list[frame.i++];
      if (node.type === 'p') {
        out.push(node.text);
        if (NON_BLANK.test(node.text)) counts.paragraphs++;
        if (node.floats.length) stack.push({ list: node.floats, i: 0 });
      } else if (node.type === 'box') {
        stack.push({ list: node.blocks, i: 0 });
      } else {
        const live = node.rows.filter((row) => !row.deleted);
        if (!live.length) continue;
        // The blank lines keep a table from running into the paragraphs around it.
        out.push('');
        for (const row of live) out.push(rowLine(row));
        out.push('');
        counts.tables++;
      }
    }
    return counts;
  }

  function assemble(documentXml, footnotesXml, endnotesXml) {
    const flags = newFlags();
    const lines = [];
    const counts = writeLines(scan(documentXml, flags), lines);
    for (const xml of [footnotesXml, endnotesXml]) {
      if (xml === null) continue;
      const noteLines = [];
      const noteCounts = writeLines(scan(xml, flags), noteLines);
      if (!noteLines.some((line) => NON_BLANK.test(line))) continue;
      flags.notes = true;
      lines.push('');
      for (const line of noteLines) lines.push(line);
      counts.paragraphs += noteCounts.paragraphs;
      counts.tables += noteCounts.tables;
    }
    const notes = [];
    if (flags.notes) notes.push('HAS_FOOTNOTES');
    if (flags.deleted) notes.push('HAS_TRACKED_CHANGES');
    if (flags.textbox) notes.push('HAS_TEXTBOXES');
    if (flags.hidden) notes.push('HAS_HIDDEN_TEXT');
    return { ok: true, text: lines.join('\n'), paragraphs: counts.paragraphs, tables: counts.tables, notes };
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  // bytes: the .docx as an ArrayBuffer or Uint8Array. inflateRaw: async (Uint8Array) => Uint8Array (an ArrayBuffer
  // is accepted too, which is what Response.arrayBuffer() gives). Resolves to
  // { ok: true, text, paragraphs, tables, notes } or { ok: false, error }; rejects only on wrong argument types.
  //
  // paragraphs counts the non-blank lines that came from paragraphs outside tables (body, text boxes and notes);
  // tables counts the tables written out as rows, so a table nested in a cell, which is flattened, is not counted.
  async function toText(bytes, inflateRaw) {
    const b = asBytes(bytes, 'bytes');
    if (typeof inflateRaw !== 'function') throw new TypeError('inflateRaw must be a function');
    try {
      return await unpack(b, inflateRaw);
    } catch (err) {
      if (err instanceof Fail) return { ok: false, error: err.code };
      throw err;
    }
  }

  // The same conversion for one XML part, without the ZIP. Footnote and endnote parts work too.
  function xmlToText(documentXml) {
    if (typeof documentXml !== 'string') throw new TypeError('documentXml must be a string');
    const lines = [];
    const counts = writeLines(scan(documentXml, newFlags()), lines);
    return { text: lines.join('\n'), paragraphs: counts.paragraphs, tables: counts.tables };
  }

  return { toText, xmlToText };
});
