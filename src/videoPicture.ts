// While a stream is live, and often still right after, Twitch gives a "?" as its picture (an address
// with /_404/): counted as no picture, the channel's shows instead (ChannelFace in VideoLogo.tsx;
// user, 2026-12-26, mockup video-channel-page.html)
export const twitchPlaceholder = (thumbnail: string | null | undefined) => !!thumbnail?.includes('/_404/')

export const realPicture = (thumbnail: string | null | undefined) => (thumbnail && !twitchPlaceholder(thumbnail) ? thumbnail : null)
