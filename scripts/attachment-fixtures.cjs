'use strict';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGMwdArGihiGlgQAT2UxgXpwLboAAAAASUVORK5CYII=';
const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCGASwn/9k=';
const webp = 'UklGRjIAAABXRUJQVlA4ICYAAACQAQCdASoBAAEAAUAmJZACdLoAA5gA/vS+7+5sc4tnd5s9x1sAAA==';

function blankPdf(size = 1024) {
  let body = '%PDF-1.4\n';
  const entries = ['0000000000 65535 f '];
  for (const object of ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] /Resources << >> >>']) {
    const id = entries.length;
    entries.push(String(body.length).padStart(10,'0') + ' 00000 n ');
    body += id + ' 0 obj\n' + object + '\nendobj\n';
  }
  const footer = 'xref\n0 4\n' + entries.join('\n') + '\ntrailer\n<< /Root 1 0 R /Size 4 >>\nstartxref\n';
  const start = size - footer.length - '0000000000\n%%EOF\n'.length;
  return Buffer.from(body.padEnd(start,' ') + footer + String(start).padStart(10,'0') + '\n%%EOF\n').toString('base64');
}

module.exports = {png,gif,jpeg,webp,blankPdf};
