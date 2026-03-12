# Threads Scraper - Posts & Profiles by Meta, No Login

Scrape public Threads (threads.net) profiles and posts without any login or API key. Extract post text, engagement metrics, media, follower counts, and more from any public profile on Meta's Threads platform.

## What does Threads Scraper do?

This actor extracts data from [Threads by Meta](https://www.threads.net) without requiring any login credentials, cookies, or API keys. It works by visiting public profile pages and intercepting the GraphQL API responses that Threads uses internally.

**Use cases:**
- **Social media monitoring** - Track what's being said about your brand on Threads
- **Influencer analysis** - Evaluate influencer reach, engagement rates, and content quality
- **Competitive intelligence** - Monitor competitor activity and messaging on Threads
- **Content research** - Find trending topics, hashtags, and content formats
- **Brand tracking** - Monitor brand mentions across Threads profiles
- **Market research** - Understand audience sentiment and engagement patterns

## Input

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `usernames` | Array of strings | `[]` | Threads usernames to scrape (without @). Example: `["zuck", "instagram"]` |
| `threadUrls` | Array of strings | `[]` | Direct URLs to specific Threads posts |
| `searchQuery` | String | `""` | Search for posts containing this text |
| `maxPosts` | Integer | `50` | Maximum posts to scrape per user (1-1000) |
| `includeReplies` | Boolean | `false` | Include reply posts in results |
| `includeReposts` | Boolean | `false` | Include reposted content in results |
| `proxyConfiguration` | Object | Apify Residential | Proxy settings |

### Input example

```json
{
    "usernames": ["zuck", "instagram"],
    "maxPosts": 100,
    "includeReplies": false,
    "includeReposts": false
}
```

### Search example

```json
{
    "searchQuery": "artificial intelligence",
    "maxPosts": 50
}
```

### Single post example

```json
{
    "threadUrls": ["https://www.threads.net/@zuck/post/ABC123"]
}
```

## Output

The actor outputs two types of records to the default dataset:

### Profile data

```json
{
    "type": "profile",
    "username": "zuck",
    "displayName": "Mark Zuckerberg",
    "bio": "Building the future of social connection.",
    "followerCount": 12500000,
    "followingCount": 450,
    "profilePicUrl": "https://...",
    "isVerified": true,
    "linkInBio": "https://about.meta.com",
    "profileUrl": "https://www.threads.net/@zuck",
    "scrapedAt": "2026-03-12T10:00:00.000Z"
}
```

### Post data

```json
{
    "type": "post",
    "username": "zuck",
    "postText": "Excited about the future of AI and open source.",
    "postUrl": "https://www.threads.net/@zuck/post/ABC123",
    "postedAt": "2026-03-11T15:30:00.000Z",
    "likeCount": 45000,
    "replyCount": 2300,
    "repostCount": 1200,
    "mediaUrls": ["https://..."],
    "mediaType": "image",
    "hashtags": ["#AI"],
    "mentions": ["@meta"],
    "quotedPost": null,
    "isReply": false,
    "isRepost": false,
    "scrapedAt": "2026-03-12T10:00:00.000Z"
}
```

## Output fields

| Field | Type | Description |
|-------|------|-------------|
| `type` | String | Either `"profile"` or `"post"` |
| `username` | String | Threads username |
| `displayName` | String | Display name (profile only) |
| `bio` | String | Profile bio (profile only) |
| `followerCount` | Number | Follower count (profile only) |
| `followingCount` | Number | Following count (profile only) |
| `profilePicUrl` | String | Profile picture URL (profile only) |
| `isVerified` | Boolean | Whether the account has a verified badge (profile only) |
| `linkInBio` | String | Link in bio (profile only) |
| `postText` | String | Full text content of the post |
| `postUrl` | String | Direct URL to the post |
| `postedAt` | String | ISO 8601 timestamp of when the post was created |
| `likeCount` | Number | Number of likes |
| `replyCount` | Number | Number of replies |
| `repostCount` | Number | Number of reposts/shares |
| `mediaUrls` | Array | URLs of attached images or videos |
| `mediaType` | String | Type of media: `"text"`, `"image"`, `"video"`, or `"carousel"` |
| `hashtags` | Array | Hashtags found in the post text |
| `mentions` | Array | @mentions found in the post text |
| `quotedPost` | Object | Info about a quoted post (if any) |
| `isReply` | Boolean | Whether this post is a reply |
| `isRepost` | Boolean | Whether this post is a repost |
| `scrapedAt` | String | ISO 8601 timestamp of when the data was scraped |

## How it works

1. **Page rendering** - Uses Puppeteer to render Threads pages (React app requires JavaScript)
2. **GraphQL interception** - Captures Threads' internal API responses via Chrome DevTools Protocol for reliable structured data
3. **DOM fallback** - Falls back to DOM extraction if API interception doesn't capture data
4. **Pagination** - Automatically scrolls to load more posts via infinite scroll
5. **Rate limiting** - Random delays (3-6 seconds) between requests to avoid detection

## Pricing

This actor uses pay-per-event pricing:
- **$0.004 per post scraped** (profile data is included free with each username)
- No charge for failed or skipped requests

## Limitations

- **Public profiles only** - Private profiles are detected and skipped with a warning
- **No login required** - This means the actor can only access publicly available data
- **Rate limits** - Threads may temporarily block requests if too many are made. The actor uses residential proxies and random delays to minimize this
- **Search** - Threads search functionality may have limited results compared to profile scraping

## Integrations

This actor can be integrated with:
- **Google Sheets** - Export results directly to a spreadsheet
- **Slack/Discord** - Set up notifications for new posts
- **Zapier/Make** - Connect to 1000+ apps
- **API** - Access results programmatically via the Apify API
- **Webhooks** - Get notified when a run completes

## Tips for best results

1. **Start small** - Test with a single username and 10-20 posts before scaling up
2. **Use residential proxies** - The default configuration uses Apify residential proxies for best reliability
3. **Respect rate limits** - Avoid scraping the same profile too frequently
4. **Filter by type** - Use `includeReplies` and `includeReposts` to get exactly the data you need
