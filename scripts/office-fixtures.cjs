'use strict';

const {deflateRawSync, crc32} = require('node:zlib');

function zip(parts) {
  const local = [], directory = [];
  let offset = 0;
  for (const [name, text] of Object.entries(parts)) {
    const data = Buffer.from(text), filename = Buffer.from(name), packed = deflateRawSync(data);
    const header = Buffer.alloc(30), central = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50);
    header.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    local.push(header, filename, packed);
    directory.push(central, filename);
    offset += header.length + filename.length + packed.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, central, end]);
}

function pdf(content, font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') {
  const pages = Array.isArray(content) ? content : [content];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(4+2*i)+' 0 R').join(' ')+'] >>',
    font,
  ];
  for (const [index,text] of pages.entries()) objects.push(
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+2*index)+' 0 R >>',
    '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream',
  );
  const offsets = [];
  let body = '%PDF-1.4\n';
  objects.forEach((value, i) => {
    offsets.push(body.length);
    body += (i + 1) + ' 0 obj\n' + value + '\nendobj\n';
  });
  const start = body.length;
  body += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets) body += String(offset).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(body + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n');
}

module.exports = {zip, pdf};
