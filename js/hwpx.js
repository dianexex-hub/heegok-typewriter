/* 희곡타자기 — 아래아한글(HWPX) 읽기·쓰기
   HWPX는 XML 파일을 묶은 zip이에요. 서버 없이 브라우저에서 만들고 읽어요.
   서식 틀(hwpx/template.json)은 python-hwpx(Apache-2.0)의 빈 문서를 바탕으로 대본용 글자·문단 모양을 더한 거예요.
   글자 모양 id: 0 본문 10pt · 7 제목 18pt 굵게 · 8 굵게 10pt · 9 기울임 회색 · 10 소제목 12pt 굵게 · 11 회색 10pt
   문단 모양 id: 0 양쪽 · 20 가운데 · 21 왼쪽 들여 · 22 내어쓰기(인물·대사) · 23 오른쪽 · 24 소제목(왼쪽) · 25 소제목(가운데) */
(function () {
  'use strict';
  const enc = new TextEncoder();
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

  /* 압축 없이(STORE) 묶는 zip. mimetype은 반드시 맨 앞 */
  function zip(entries) {
    const parts = [], central = []; let off = 0;
    for (const e of entries) {
      const name = enc.encode(e.name), data = typeof e.data === 'string' ? enc.encode(e.data) : e.data, crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true);
      lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true); ch.setUint16(12, 0, true); ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, off, true);
      central.push(new Uint8Array(ch.buffer), name);
      off += 30 + name.length + data.length;
    }
    const csize = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, csize, true); end.setUint32(16, off, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/hwp+zip' });
  }

  async function unzip(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf); let e = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('zip 파일이 아니에요');
    const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const out = {};
    for (let k = 0; k < n; k++) {
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
      const ds = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true), raw = u8.subarray(ds, ds + csize);
      out[name] = { method, raw };
      p += 46 + nl + xl + cl;
    }
    out.read = async (name) => {
      const f = out[name]; if (!f) return null;
      if (f.method === 0) return new TextDecoder().decode(f.raw);
      if (f.method === 8) { const s = new Blob([f.raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')); return await new Response(s).text(); }
      throw new Error('지원하지 않는 압축 방식이에요');
    };
    return out;
  }

  const X = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  /* 줄바꿈은 hp:lineBreak, 탭은 hp:tab — 한글이 쓰는 방식 그대로 hp:t 안에 넣어요 */
  const T = s => X(s).replace(/\r/g, '').replace(/\t/g, '<hp:tab/>').replace(/\n/g, '<hp:lineBreak/>');

  let tplCache = null;
  async function template(url) { if (!tplCache) { const r = await fetch(url || 'hwpx/template.json'); if (!r.ok) throw new Error('한글 서식 틀을 불러오지 못했어요'); tplCache = await r.json(); } return tplCache; }

  /* paras: [{runs:[{t, c}], p, br}]  t=글자, c=글자 모양 id, p=문단 모양 id, br=앞에서 쪽 나누기 */
  async function build(title, paras, opts = {}) {
    const tpl = await template(opts.templateUrl);
    let id = 1;
    const body = paras.map(pa => `<hp:p id="${id++}" paraPrIDRef="${pa.p || 0}" styleIDRef="0" pageBreak="${pa.br ? 1 : 0}" columnBreak="0" merged="0">` +
      (pa.runs && pa.runs.length ? pa.runs : [{ t: '' }]).map(r => `<hp:run charPrIDRef="${r.c || 0}">${r.t ? `<hp:t>${T(r.t)}</hp:t>` : '<hp:t/>'}</hp:run>`).join('') + '</hp:p>').join('');
    const section = tpl.secHead + body + tpl.secTail;
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const hpf = tpl['Contents/content.hpf'].replace('<opf:title/>', `<opf:title>${X(title)}</opf:title>`).replace(/(name="CreatedDate" content="text">)[^<]*/, `$1${now}`).replace(/(name="ModifiedDate" content="text">)[^<]*/, `$1${now}`).replace(/(name="date" content="text">)[^<]*/, '$1');
    const preview = paras.map(pa => (pa.runs || []).map(r => r.t || '').join('')).join('\r\n').slice(0, 1000);
    return zip([
      { name: 'mimetype', data: tpl.mimetype },
      { name: 'version.xml', data: tpl['version.xml'] },
      { name: 'Contents/header.xml', data: tpl['Contents/header.xml'] },
      { name: 'Contents/section0.xml', data: section },
      { name: 'Preview/PrvText.txt', data: preview },
      { name: 'settings.xml', data: tpl['settings.xml'] },
      { name: 'META-INF/container.rdf', data: tpl['META-INF/container.rdf'] },
      { name: 'Contents/content.hpf', data: hpf },
      { name: 'META-INF/container.xml', data: tpl['META-INF/container.xml'] },
      { name: 'META-INF/manifest.xml', data: tpl['META-INF/manifest.xml'] }
    ]);
  }

  /* .hwpx → 문단 글자 목록 (탭은 \t, 줄바꿈은 \n) */
  async function readText(buf) {
    const z = await unzip(buf); const names = Object.keys(z).filter(k => /^Contents\/section\d+\.xml$/.test(k)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)));
    if (!names.length) throw new Error('한글 문서(.hwpx)가 아니에요');
    const out = [];
    for (const n of names) {
      const doc = new DOMParser().parseFromString(await z.read(n), 'application/xml');
      for (const p of doc.getElementsByTagNameNS('*', 'p')) {
        if (p.parentNode && p.parentNode.localName !== 'sec') continue; // 표·글상자 안 문단은 건너뛰기
        let s = '';
        const walk = el => { for (const c of el.childNodes) { if (c.nodeType === 3) { if (el.localName === 't') s += c.nodeValue; } else if (c.localName === 'tab') s += '\t'; else if (c.localName === 'lineBreak') s += '\n'; else if (c.localName !== 'secPr' && c.localName !== 'ctrl' && c.localName !== 'linesegarray') walk(c); } };
        walk(p); out.push(s);
      }
    }
    return out;
  }

  window.HWPX = { build, readText, zip, unzip };
})();
