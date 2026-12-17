// A host's main domain: news.amazon.com → amazon.com, m.youtube.com → youtube.com. Used for Mail's
// safe senders and for the link card sites ("Show cards for youtube.com"). Endings that take two
// parts stay whole (shop.example.co.uk → example.co.uk, not co.uk). An address (192.168.1.10) or a
// one-part name (localhost) stays as it is.

const TWO_PART_END = /\.(co|com|org|net|gov|ac|edu|ne|or|go)\.[a-z]{2}$/

export function mainDomain(host: string) {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (/^[\d.]+$/.test(name) || name.includes(':') || !name.includes('.')) return name
  return name.split('.').slice(TWO_PART_END.test(name) ? -3 : -2).join('.')
}
