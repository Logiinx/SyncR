import { Fragment, useContext } from 'react'
import { locale, percentText, plural, t, textKey, type TextKey } from './i18n'
import { ArrowRight, ChevronRight, Flame, Hourglass, KeyRound, Play, ThumbsUp, TriangleAlert, Trophy } from 'lucide-react'
import type { Game } from './db'
import { PlaytimesContext, playtimeText, usePlaytime } from './playtimes'
import { useShortPlaytime } from './gamesOptions'
import BackButton from './BackButton'
import Window from './Window'
import CloseButton from './CloseButton'
import { modeNames, useGameExtras } from './gameExtras'
import { openLink } from './links'
import TrailerPlayer from './TrailerPlayer'
import { playerHere } from './videoLinks'
import { HoverTip } from './InfoTip'
import { PriceHistory } from './PriceChart'
import { discountText, saleTable, useSaleGuess, type SaleGuess, type SalePiece } from './saleGuess'
import { formatEuros, listPricesLoading, pricesFit, reviewsVerdict, saleEndText, useGamePrices, useKnownPrice, type GamePrices } from './prices'

// The extra details in the game windows (gameExtras.ts): developer, publisher, game modes, and
// the trailer (a button that opens a panel beside the window). Nothing shows when they can't
// load (offline, game search not set up).

export function GameExtrasInfo({ igdbId }: { igdbId: number }) {
  const extras = useGameExtras(igdbId)
  if (extras === undefined) return <ExtrasPlaceholder />
  if (!extras) return null
  const lines: [TextKey, string][] = [
    [textKey('Developer'), extras.developers.join(', ')],
    [textKey('Publisher'), extras.publishers.join(', ')],
    [textKey('Modes'), modeNames(extras.modes)],
  ]
  return (
    <dl className="game-extras">
      {lines
        .filter(([, names]) => names)
        .map(([label, names]) => (
          <div key={label}>
            <dt>{t(label)}</dt>
            <dd>{names}</dd>
          </div>
        ))}
    </dl>
  )
}

// While they load: gray lines where Developer, Publisher and Modes will be, as tall as them, so
// what's below doesn't move when they arrive (the game window grows downward: Window.tsx)
function ExtrasPlaceholder() {
  return (
    <dl className="game-extras loading" role="status" aria-label={t('Loading')}>
      {[0, 1, 2].map((line) => (
        <div key={line}>
          <dt><span className="skeleton" /></dt>
          <dd><span className="skeleton" /></dd>
        </div>
      ))}
    </dl>
  )
}

// While they load: gray lines where the reviews (a game that's out), the Steam price, the key
// price and the lowest prices will be (the chart's room can't be known: not every game has one)
function PricesPlaceholder({ reviews }: { reviews: boolean }) {
  return (
    <div className="game-prices loading" role="status" aria-label={t('Loading')}>
      {reviews && <div className="game-reviews"><span className="skeleton" /></div>}
      <div><span className="skeleton" /></div>
      <div><span className="skeleton" /></div>
      <p className="price-lows"><span className="skeleton" /></p>
    </div>
  )
}

// Steam's reviews above the prices: "👍 87% positive · 920,463 reviews". One thumb, three
// positions (up, sideways, down), it and the percentage green, yellow or red.
function ReviewsLine({ reviews }: { reviews: NonNullable<GamePrices['reviews']> }) {
  const verdict = reviewsVerdict(reviews.percent)
  return (
    <div className={`game-reviews ${verdict}`} title={t('Steam reviews')}>
      <ThumbsUp className="price-icon" aria-label={t('Steam reviews')} />
      <span className="game-reviews-text">
        <span className="game-reviews-part"><span className="game-reviews-percent">{percentText(reviews.percent)}</span> {t('positive')}</span>
        <span className="game-reviews-part dim">{plural(reviews.count, '{count} review', '{count} reviews', { count: reviews.count.toLocaleString(locale()) })}</span>
      </span>
    </div>
  )
}

// Prices in the game windows (prices.ts), same look as the To buy list (GamePriceLine): Steam
// logo + price + green discount badge (and the old price), key icon + the cheapest key that
// works in France (GG.deals), then the all-time lows. A price opens its Steam or GG.deals page.
// Nothing shows for games not on Steam or when prices can't load.
// When the prices are for another product than this game (IGDB linked the wrong Steam page):
// "Prices for: …" (fix the link on igdb.com). Borrowed from the main game: "Prices from …", dim.
export function GamePricesInfo({ igdbId, name, released }: { igdbId: number; name: string; released: boolean }) {
  const prices = useGamePrices(igdbId)
  if (prices === undefined) return <PricesPlaceholder reviews={released} />
  if (!prices) return null
  const { steam, deals } = prices
  // Borrowed from the main game: said plainly, it's expected (no warning)
  const check = prices.from ? (
    <p className="price-from">{t('Prices from {name}', { name: prices.from })}</p>
  ) : !pricesFit(name, prices) && (
    <p className="price-mismatch">
      <TriangleAlert size={13} /> {t('Prices for: {name}', { name: prices.name ?? '' })}
    </p>
  )
  // Not those of another product (the wrong Steam page)
  const reviews = prices.reviews && (prices.from || pricesFit(name, prices)) && <ReviewsLine reviews={prices.reviews} />
  if (isFree(prices)) {
    return (
      <div className="game-prices">
        {reviews}
        <div>
          <button className="price-link text-link" onClick={() => openLink(prices.steamUrl)}>
            <SteamIcon /> {t('Free')}
          </button>
        </div>
        {check}
      </div>
    )
  }
  const lows = [
    deals?.retailLow && lowText(t('store'), deals.retailLow),
    deals?.keyshopsLow && lowText(t('key'), deals.keyshopsLow),
  ].filter(Boolean)
  const steamWins = steamIsCheapest(prices)
  const keyWins = !!steam && deals?.keyshops != null && !steamWins
  const saleEnd = saleEndText(prices)
  return (
    <div className="game-prices">
      {reviews}
      <div>
        <button className={keyWins ? 'price-link text-link price-dearer' : 'price-link text-link'} onClick={() => openLink(prices.steamUrl)}>
          <SteamIcon cheapest={steamWins} /> {steam ? formatEuros(steam.final) : t('Not sold')}
        </button>
        {steam && steam.discount > 0 && (
          <>
            <span className="price-badge">{discountText(steam.discount)}</span>
            <s className="price-was">{formatEuros(steam.initial)}</s>
          </>
        )}
        {steamAtLowest(prices) && <LowestEver />}
        {saleEnd && <span className={saleEnd.lastDay ? 'price-until last-day' : 'price-until'}>{saleEnd.text}</span>}
      </div>
      {deals && (
        <div>
          <button className={steamWins ? 'price-link text-link price-dearer' : 'price-link text-link'} onClick={() => openLink(deals.url)}>
            <KeyRound className="price-icon" aria-label={t('Key')} /> {deals.keyshops ? formatEuros(deals.keyshops) : t('Not sold')}
          </button>
          {keyAtLowest(prices) && <LowestEver />}
        </div>
      )}
      {lows.length > 0 && <p className="price-lows">{t('Lowest ever: {prices}', { prices: lows.join(' · ') })}</p>}
      {steam && <PriceHistory prices={prices} place="title" />}
      {steam && <SaleGuessLines prices={prices} place="title" />}
      {check}
    </div>
  )
}

// HowLongToBeat's times in the game window (playtimes.ts): "⌛ Main story 52 h · Main + extras
// 104 h", then "🏆 175 h" under it, its trophy under the hourglass (100%: a gold trophy, like 100%
// achievements); only a 100% time: just that line, no hourglass. Its page is opened or changed
// from the game's right-click menu (gameMenu.ts). Not found: a dim line saying so. Nothing until
// it's been asked (a game just added: ~2 s).
// place: under the title on a PC; on a phone the title's column beside the cover is too narrow, so
// it's a full-width row under the cover instead (GameDialog shows both, CSS keeps one).
export function GamePlaytimeInfo({ game, place }: { game: Game; place: 'title' | 'row' }) {
  // The Games page's copy (already read) until this game's own arrives: shown from the window's
  // first frame, so nothing below jumps a moment later
  const shared = useContext(PlaytimesContext)?.get(game.id)
  const row = usePlaytime(game.id) ?? shared
  if (!row) return null
  const times = [
    { label: t('Main story'), seconds: row.main },
    { label: t('Main + extras'), seconds: row.plus },
  ].filter((time) => time.seconds > 0)
  const found = row.hltbId !== null
  const full = found ? row.full : 0
  const everything = t('Everything (100%)')
  return (
    <div className={`game-playtime in-${place}`}>
      {(times.length > 0 || !full) && (
        <>
          <Hourglass className="price-icon" aria-label={t('Time to beat')} />
          <span className="game-playtime-times">
            {!found ? (
              <span className="game-playtime-none">{t('Not found on HowLongToBeat')}</span>
            ) : times.length === 0 ? (
              <span className="game-playtime-none">{t('No times yet on HowLongToBeat')}</span>
            ) : (
              times.map(({ label, seconds }) => (
                <span key={label} className="game-playtime-part">
                  <span className="game-playtime-label">{label}</span> {playtimeText(seconds)}
                </span>
              ))
            )}
          </span>
        </>
      )}
      {full > 0 && (
        <>
          <Trophy className="price-icon game-playtime-trophy" aria-label={everything}><title>{everything}</title></Trophy>
          <span className="game-playtime-times">{playtimeText(full)}</span>
        </>
      )}
    </div>
  )
}

// One time on the Games page's tiles, rows and Playing cards: a dim "⌛ 27 h" (🏆 for 100%), the
// one picked in Games settings. useShortTime: 0 when off, or until it's known (PlaytimesContext); a
// game without the picked time shows none (another time would mix them up).
export function useShortTime(gameId: string) {
  const picked = useShortPlaytime()
  const row = useContext(PlaytimesContext)?.get(gameId)
  return picked === 'off' || !row ? 0 : row[picked]
}
export function PlaytimeShort({ seconds }: { seconds: number }) {
  const picked = useShortPlaytime()
  const full = picked === 'full'
  const title = full ? t('Everything (100%) on HowLongToBeat') : picked === 'plus' ? t('Main + extras on HowLongToBeat') : t('Main story on HowLongToBeat')
  return (
    <span className={full ? 'game-playtime-short full' : 'game-playtime-short'} title={title}>
      {full ? <Trophy aria-hidden /> : <Hourglass aria-hidden />}
      {playtimeText(seconds)}
    </span>
  )
}

// An all-time low, e.g. "store 16,55 €"; just "Free" rather than "store 0,00 €" (a past giveaway)
const lowText = (where: string, price: string) => (Number(price) === 0 ? t('Free') : `${where} ${formatEuros(price)}`)

// Free to play: Steam gives no price and GG.deals says 0 in stores (key shops may still list odd
// prices for it, e.g. Dota 2: hidden)
function isFree({ steam, deals }: GamePrices) {
  return !steam && deals?.retail != null && Number(deals.retail) === 0
}

// Steam costs no more than the cheapest key (user: equal counts, Steam is the safer buy). Only
// when there is a key price to compare with.
function steamIsCheapest({ steam, deals }: GamePrices) {
  return !!steam && deals?.keyshops != null && steam.final / 100 <= Number(deals.keyshops)
}

// At its lowest price ever (GG.deals history). Steam: GG.deals has no Steam-only history, so
// this compares with the lowest of all official stores (user's choice: never wrong when shown,
// may miss a Steam-only low).
function steamAtLowest({ steam, deals }: GamePrices) {
  return !!steam && deals?.retailLow != null && steam.final <= Math.round(Number(deals.retailLow) * 100)
}

function keyAtLowest({ deals }: GamePrices) {
  return deals?.keyshops != null && deals.keyshopsLow != null && Number(deals.keyshops) <= Number(deals.keyshopsLow)
}

// A small orange flame after a price at its lowest ever
function LowestEver() {
  return (
    <span className="price-flame" title={t('Lowest price ever')}>
      <Flame aria-label={t('Lowest price ever')} fill="currentColor" />
    </span>
  )
}

// Steam's logo (Simple Icons, CC0), lucide has no brand icons. Yellow when Steam is the cheapest
// (price line only; the star used to say it there).
export function SteamIcon({ cheapest }: { cheapest?: boolean }) {
  return (
    <svg
      className={cheapest ? 'price-icon steam-cheapest' : 'price-icon'}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-label={cheapest ? t('Steam, cheaper than keys') : 'Steam'}
    >
      {cheapest && <title>{t('Cheaper on Steam than keys')}</title>}
      <path d="M11.979 0C5.678 0 .511 4.86.022 11.037l6.432 2.658c.545-.371 1.203-.59 1.912-.59.063 0 .125.004.188.006l2.861-4.142V8.91c0-2.495 2.028-4.524 4.524-4.524 2.494 0 4.524 2.031 4.524 4.527s-2.03 4.525-4.524 4.525h-.105l-4.076 2.911c0 .052.004.105.004.159 0 1.875-1.515 3.396-3.39 3.396-1.635 0-3.016-1.173-3.331-2.727L.436 15.27C1.862 20.307 6.486 24 11.979 24c6.627 0 11.999-5.373 11.999-12S18.605 0 11.979 0zM7.54 18.21l-1.473-.61c.262.543.714.999 1.314 1.25 1.297.539 2.793-.076 3.332-1.375.263-.63.264-1.319.005-1.949s-.75-1.121-1.377-1.383c-.624-.26-1.29-.249-1.878-.03l1.523.63c.956.4 1.409 1.5 1.009 2.455-.397.957-1.497 1.41-2.454 1.012H7.54zm11.415-9.303c0-1.662-1.353-3.015-3.015-3.015-1.665 0-3.015 1.353-3.015 3.015 0 1.665 1.35 3.015 3.015 3.015 1.663 0 3.015-1.35 3.015-3.015zm-5.273-.005c0-1.252 1.013-2.266 2.265-2.266 1.249 0 2.266 1.014 2.266 2.266 0 1.251-1.017 2.265-2.266 2.265-1.253 0-2.265-1.014-2.265-2.265z" />
    </svg>
  )
}

// To buy list (user's pick "B"): Steam logo + price + green discount badge, key icon + cheapest
// key. Two lines in the grid, one line in the list (CSS). Only prices already looked up (at
// start, or when the list opens); not known yet: a placeholder while the lookup runs, else nothing.
export function GamePriceLine({ igdbId }: { igdbId: number }) {
  const prices = useKnownPrice(igdbId)
  if (prices === undefined && listPricesLoading()) {
    return (
      <div className="game-price-line" aria-label={t('Loading prices')}>
        <span className="skeleton" style={{ width: '4.5em' }} />
        <span className="skeleton" style={{ width: '3.5em' }} />
      </div>
    )
  }
  if (!prices) return null
  const { steam, deals } = prices
  if (isFree(prices)) {
    return (
      <div className="game-price-line">
        <span>
          <SteamIcon /> {t('Free')}
        </span>
      </div>
    )
  }
  if (!steam && !deals?.keyshops) return null
  // With both prices, the pricier one is gray (user's choice), so the deal shows at a glance
  const steamWins = steamIsCheapest(prices)
  return (
    <div className="game-price-line">
      {steam && (
        <HoverTip className={deals?.keyshops && !steamWins ? 'price-dearer' : undefined} tip={() => <SaleGuessTip prices={prices} />}>
          <SteamIcon cheapest={steamWins} /> {formatEuros(steam.final)}
          {steam.discount > 0 && <span className="price-badge">{discountText(steam.discount)}</span>}
          {steamAtLowest(prices) && <LowestEver />}
        </HoverTip>
      )}
      {deals?.keyshops && (
        <span className={steamWins ? 'price-dearer' : undefined}>
          <KeyRound className="price-icon" aria-label={t('Key')} /> {formatEuros(deals.keyshops)}
          {keyAtLowest(prices) && <LowestEver />}
        </span>
      )}
    </div>
  )
}

// The next Steam sale guess (saleGuess.ts) as a small table under the lowest prices in the game
// windows: a row per sale (name · dates · "in 33 days"), then the game's own with the estimated
// sale price. Nothing while it loads or when there's nothing to say. In the game window on a
// phone, the prices' column beside the cover is too narrow: a full-width row under it instead
// (GameSaleRow, CSS keeps one).
function SaleGuessLines({ prices, place }: { prices: GamePrices; place: 'title' | 'row' }) {
  const guess = useSaleGuess(prices, true)
  if (!guess) return null
  return <SaleTable guess={guess} prices={prices} className={`sale-guess in-${place}`} />
}

// Its table, also in the hover box on a list's Steam price
function SaleTable({ guess, prices, className }: { guess: SaleGuess; prices: GamePrices; className: string }) {
  const { sales, noBigSale, game } = saleTable(guess, prices.steam?.initial ?? null)
  return (
    <div className={`sale-table ${className}`}>
      {sales.map((sale) => (
        <Fragment key={sale.name}>
          <span className="sale-name">
            {sale.name}
            {sale.notSteam && <sup>1</sup>}
          </span>
          <span className="sale-value">{sale.dates}</span>
          <span className={sale.now ? 'sale-value' : undefined}>{sale.when}</span>
        </Fragment>
      ))}
      {noBigSale && <span className="sale-wide-all">{t('No big Steam sale announced yet')}</span>}
      {game && (
        <>
          <span className="sale-rule" />
          <span className="sale-name">{t('This game')}</span>
          {game.never && <span className="sale-wide">{t('No Steam discount in the last 2 years')}</span>}
          {game.estimate && (
            <>
              <span className="sale-estimate">
                <span className="sale-value discount">{discountText(game.estimate.cut)}</span>
                <ArrowRight className="sale-arrow" aria-hidden />
                <span className="sale-value">≈ {formatEuros(game.estimate.price)}</span>
              </span>
              <span>{game.estimate.from === 'lastYear' ? t('last year') : t('usually')}</span>
            </>
          )}
          {game.facts.length > 0 && <SaleFacts facts={game.facts} wide={game.estimate ? 'under' : 'beside'} />}
        </>
      )}
      {sales.some((sale) => sale.notSteam) && (
        <span className="sale-wide-all sale-footnote">
          <sup>1</sup> {t('not a Steam sale')}
        </span>
      )}
    </div>
  )
}

// The game's other facts ("usually −40% · last sale 12 Aug 2026 (−35%)"), each kept on one line
// (wrapping only between them, the " ·" ending one): beside "This game", or under the estimate
function SaleFacts({ facts, wide }: { facts: SalePiece[]; wide: 'beside' | 'under' }) {
  return (
    <span className={`sale-parts sale-wide${wide === 'under' ? ' sale-under' : ''}`}>
      {facts.map((fact, i) => (
        <span key={i}>
          {fact.map((segment, j) =>
            segment.value ? <span key={j} className={segment.discount ? 'sale-value discount' : 'sale-value'}>{segment.text}</span> : segment.text,
          )}
        </span>
      ))}
    </span>
  )
}

// The game windows' row of it (and the price chart) on a phone (the prices the window loaded: no
// lookup of its own)
export function GameSaleRow({ igdbId }: { igdbId: number }) {
  const prices = useKnownPrice(igdbId)
  if (!prices?.steam) return null
  return (
    <>
      <PriceHistory prices={prices} place="row" />
      <SaleGuessLines prices={prices} place="row" />
    </>
  )
}

// The same in a box when hovering a Steam price in the Games lists (asked only then)
function SaleGuessTip({ prices }: { prices: GamePrices }) {
  const guess = useSaleGuess(prices, true)
  if (guess === undefined) return <span className="sale-guess-dim">{t('Looking for Steam sales…')}</span>
  if (guess === null) return <span className="sale-guess-dim">{t('No sale information for this game')}</span>
  return <SaleTable guess={guess} prices={prices} className="sale-guess-tip" />
}

// "Watch trailer", the game windows' main (blue) button: opens the trailer view (PC,
// TrailerTheater) or the panel below the window (phone, with an arrow pointing down). Only shown
// when the game has a trailer.
export function TrailerButton(props: { igdbId: number; open: boolean; onToggle: () => void }) {
  const extras = useGameExtras(props.igdbId)
  // Always in place, so nothing below it jumps: dim and pulsing while loading, gray when there's none
  if (!extras?.trailer) {
    const loading = extras === undefined
    return (
      <button className={`gd-action trailer-toggle${loading ? ' loading' : ''}`} disabled>
        <Play size={15} fill="currentColor" />
        <span>{loading ? t('Watch trailer') : extras ? t('No trailer') : t('Trailer unavailable')}</span>
      </button>
    )
  }
  return (
    <button className={`gd-action trailer-toggle${props.open ? ' open' : ''}`} onClick={props.onToggle}>
      <Play size={15} fill="currentColor" /> <span>{t('Watch trailer')}</span>
      <ChevronRight size={15} className="trailer-arrow" />
    </button>
  )
}

// PC: the trailer view (opened by TrailerButton, in place of the game window). A header bar
// with the game's info (title; release, platforms, modes; developer, publisher) and the
// buttons, then the player as big as the window allows, keeping its 16:9 shape. Back, Escape
// or a click outside go back to the game window; ✕ closes both. The player loads only now:
// SyncR's own where the Video tab shows (TrailerPlayer), else YouTube's.
export function TrailerTheater(props: {
  igdbId: number
  title: string
  release: string
  platforms: string
  onBack: () => void
  onClose: () => void
}) {
  const extras = useGameExtras(props.igdbId)
  const ownPlayer = playerHere() // our player where the Video tab shows (TrailerPlayer)
  const trailer = extras?.trailer
  if (!trailer) return null
  const details = [props.release, props.platforms, modeNames(extras.modes)].filter(Boolean)
  const companies = [
    extras.developers.length > 0 && t('Developer: {names}', { names: extras.developers.join(', ') }),
    extras.publishers.length > 0 && t('Publisher: {names}', { names: extras.publishers.join(', ') }),
  ].filter(Boolean)
  return (
    // A click outside or Escape goes back to the game; ✕ closes it
    <Window className="trailer-theater" label={`${props.title}: ${trailer.name}`} onClose={props.onBack}>
      <header className="trailer-theater-bar">
        <BackButton onClick={props.onBack} title={t('Back to the game')} />
        <div className="trailer-theater-info">
          <h2 title={props.title}>{props.title}</h2>
          <p title={details.join(' · ')}>{details.join(' · ')}</p>
          {companies.length > 0 && <p title={companies.join(' · ')}>{companies.join(' · ')}</p>}
        </div>
        <button className="game-trailer-link" onClick={() => openLink(`https://www.youtube.com/watch?v=${trailer.id}`)}>
          {t('Open on YouTube')}
        </button>
        <CloseButton onClick={props.onClose} />
      </header>
      {ownPlayer ? (
        <TrailerPlayer youtubeId={trailer.id} onBack={props.onBack} />
      ) : (
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${trailer.id}?autoplay=1&rel=0`}
          title={trailer.name}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      )}
    </Window>
  )
}

// Phone: the trailer panel (opened by TrailerButton) below the window, as wide as it.
// Both views: YouTube's player (the privacy-friendly youtube-nocookie address), loaded only when
// opened; YouTube picks the quality from the player's size and the connection (apps can't choose
// it anymore). "Open on YouTube" in case the player can't show (e.g. age-restricted videos).
export function TrailerPanel({ igdbId }: { igdbId: number }) {
  const trailer = useGameExtras(igdbId)?.trailer
  if (!trailer) return null
  return (
    <div className="dialog trailer-panel" onMouseDown={(e) => e.stopPropagation()}>
      <iframe
        src={`https://www.youtube-nocookie.com/embed/${trailer.id}?autoplay=1&rel=0`}
        title={trailer.name}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
      />
      <div className="trailer-panel-foot">
        <span title={trailer.name}>{trailer.name}</span>
        <button className="game-trailer-link" onClick={() => openLink(`https://www.youtube.com/watch?v=${trailer.id}`)}>
          {t('Open on YouTube')}
        </button>
      </div>
    </div>
  )
}
