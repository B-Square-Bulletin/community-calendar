// One rule for ICS text values (RFC 5545 §3.3.11), shared by the browser
// download, the my-picks personal feed and validate-feed. The site loads it as
// a classic script and the Deno functions import it for its globalThis side
// effect, so it must stay free of imports and exports. It lives under
// functions/_shared so a Docker-based deploy bundles it with each function.

function escapeICS(text) {
  if (!text) return '';
  return (
    text
      .replace(/\r\n/g, '\n')
      // A bare CR is a line break too; emitting it raw splits the property
      // line and makes the whole feed invalid.
      .replace(/\r/g, '\n')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\n/g, '\\n')
  );
}

function unescapeICS(text) {
  if (!text) return '';
  // One pass: "\\n" is a literal backslash followed by "n", not a newline.
  return text.replace(/\\([\\;,nN])/g, (match, escaped) =>
    escaped === 'n' || escaped === 'N' ? '\n' : escaped
  );
}

// RFC 5545 §3.1: a content line is at most 75 octets and is folded with CRLF
// plus one space. Iterate code points so a multi-byte character is never split.
function foldICS(line) {
  const parts = [];
  let current = '';
  let octets = 0;
  for (const character of line) {
    const codePoint = character.codePointAt(0);
    const size = codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    if (octets + size > 75) {
      parts.push(current);
      current = ' ' + character;
      octets = 1 + size;
    } else {
      current += character;
      octets += size;
    }
  }
  parts.push(current);
  return parts.join('\r\n');
}

if (typeof globalThis !== 'undefined') {
  globalThis.escapeICS = escapeICS;
  globalThis.unescapeICS = unescapeICS;
  globalThis.foldICS = foldICS;
}
