// ──────────────────────────────────────────────
// Meta's names for where an ad ran, and the names the pixel sees.
//
// Insights says ("instagram", "instagram_stories"); the {{placement}}
// macro writes "Instagram_Stories" in the landing URL. Money lives on
// the first and visits on the second, so cost per purchase needs both to
// be the same word.
//
// Meta documents neither list in full. A position that is not here keeps
// its own key and simply never gets a cost: a missing number is better
// than the spend of one place printed on another.
// ──────────────────────────────────────────────

// Right-hand names are the macro's, lowercased.

/** Facebook's feed on phone and computer. Insights reports them as one
 *  place unless the account has device reporting switched on. */
export const FACEBOOK_FEED = "facebook_feed";

const BY_POSITION: Record<string, Record<string, string>> = {
	facebook: {
		feed: FACEBOOK_FEED,
		story: "facebook_stories",
		stories: "facebook_stories",
		reels: "facebook_mobile_reels",
		instream_video: "facebook_instream_video",
		marketplace: "facebook_marketplace",
		profile_feed: "facebook_profile_feed",
		right_hand_column: "facebook_right_column",
		notification: "facebook_notification",
	},
	instagram: {
		feed: "instagram_feed",
		story: "instagram_stories",
		stories: "instagram_stories",
		reels: "instagram_reels",
		search: "instagram_search",
		profile_feed: "instagram_profile_feed",
		explore: "instagram_explore",
	},
	threads: { feed: "threads_feed" },
	whatsapp: { status: "whatsapp_status" },
};

/** Key for a row of the publisher_platform + platform_position breakdown. */
export function placementKeyFromInsights(platform: string, position: string): string {
	const p = platform.trim().toLowerCase();
	if (p === "audience_network") return "an";
	const pos = position
		.trim()
		.toLowerCase()
		.replace(/^(facebook|instagram|ig|threads|whatsapp|messenger)_/, "");
	return BY_POSITION[p]?.[pos] ?? `${p}/${pos}`;
}
