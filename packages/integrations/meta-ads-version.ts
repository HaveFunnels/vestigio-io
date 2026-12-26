/**
 * Marketing API version, in one place.
 *
 * It used to be written in four files. Meta expires an ads version about a
 * year after the next one ships and then answers with an error, so the
 * four have to move together. Check the expiry table when bumping:
 * https://developers.facebook.com/documentation/ads-commerce/marketing-api/versions
 */
export const META_ADS_API_VERSION = "v27.0";

export const META_ADS_GRAPH_BASE = `https://graph.facebook.com/${META_ADS_API_VERSION}`;
