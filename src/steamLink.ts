// A Steam link pasted in the game search (igdb.ts searchGames): a game's page (its store page or
// community hub, or Steam's short link), or another page: a package, a bundle, a sale…

export type SteamLink = { app: number } | 'other'

const STEAM_SITE = /(?:^|[\s/.])(?:store\.steampowered\.com|steamcommunity\.com|s\.team)\/(\S*)/i
const GAME_PAGE = /^(?:agecheck\/)?(?:app|a)\/(\d+)(?![^/?#])/i

// undefined: no Steam link in this text, an ordinary search
export function steamLink(text: string): SteamLink | undefined {
  const site = text.match(STEAM_SITE)
  if (!site) return undefined
  const game = site[1].match(GAME_PAGE)
  return game ? { app: Number(game[1]) } : 'other'
}
