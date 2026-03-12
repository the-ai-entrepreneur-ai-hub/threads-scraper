import { Actor, log } from 'apify';
import { PuppeteerCrawler } from 'crawlee';

// Constants
const BASE_URL = 'https://www.threads.net';
const SCROLL_DELAY_MS = 2000;
const REQUEST_DELAY_MIN = 3000;
const REQUEST_DELAY_MAX = 6000;

// GraphQL API response data collected via network interception
const graphqlData = new Map();

/**
 * Random delay between min and max milliseconds
 */
function randomDelay(min = REQUEST_DELAY_MIN, max = REQUEST_DELAY_MAX) {
    const ms = Math.floor(Math.random() * (max - min + 1)) + min;
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extract hashtags from text
 */
function extractHashtags(text) {
    if (!text) return [];
    const matches = text.match(/#[\w\u00C0-\u024F]+/g);
    return matches ? [...new Set(matches)] : [];
}

/**
 * Extract @mentions from text
 */
function extractMentions(text) {
    if (!text) return [];
    const matches = text.match(/@[\w.]+/g);
    return matches ? [...new Set(matches)] : [];
}

/**
 * Parse a Threads relative time string (e.g., "2h", "3d", "1w") to ISO date
 */
function parseRelativeTime(relativeStr) {
    if (!relativeStr) return null;

    // If it's already a full date string, return it
    if (relativeStr.includes(',') || relativeStr.includes('/') || relativeStr.match(/^\d{4}-/)) {
        return relativeStr;
    }

    const now = new Date();
    const match = relativeStr.match(/^(\d+)([smhdw])$/);
    if (match) {
        const num = parseInt(match[1], 10);
        const unit = match[2];
        const offsets = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
        return new Date(now.getTime() - num * (offsets[unit] || 0)).toISOString();
    }

    return relativeStr;
}

/**
 * Parse engagement count strings like "1.2K", "3M", "500"
 */
function parseCount(countStr) {
    if (!countStr) return 0;
    const cleaned = String(countStr).trim().toLowerCase().replace(/,/g, '');
    if (cleaned === '' || cleaned === '-') return 0;

    const multipliers = { k: 1000, m: 1000000, b: 1000000000 };
    const match = cleaned.match(/^([\d.]+)([kmb])?$/);
    if (match) {
        const num = parseFloat(match[1]);
        const mult = multipliers[match[2]] || 1;
        return Math.round(num * mult);
    }
    return parseInt(cleaned, 10) || 0;
}

/**
 * Try to extract user data from GraphQL responses intercepted via CDP
 */
function extractUserFromGraphQL(username) {
    for (const [, data] of graphqlData) {
        try {
            const user = findUserInObject(data, username);
            if (user) return user;
        } catch {
            // ignore parse errors
        }
    }
    return null;
}

/**
 * Recursively find user data in a nested object
 */
function findUserInObject(obj, username) {
    if (!obj || typeof obj !== 'object') return null;

    if (obj.username === username && (obj.follower_count !== undefined || obj.full_name !== undefined)) {
        return obj;
    }

    for (const value of Object.values(obj)) {
        const found = findUserInObject(value, username);
        if (found) return found;
    }
    return null;
}

/**
 * Extract threads/posts from GraphQL intercepted data
 */
function extractThreadsFromGraphQL() {
    const threads = [];
    for (const [, data] of graphqlData) {
        try {
            findThreadsInObject(data, threads);
        } catch {
            // ignore
        }
    }
    return threads;
}

/**
 * Recursively find thread objects in nested data
 */
function findThreadsInObject(obj, results) {
    if (!obj || typeof obj !== 'object') return;

    // Look for thread_items arrays (Threads API pattern)
    if (Array.isArray(obj.thread_items)) {
        for (const item of obj.thread_items) {
            if (item?.post) {
                results.push(item.post);
            }
        }
        return;
    }

    // Look for post objects with text_post_app_info
    if (obj.text_post_app_info && obj.caption) {
        results.push(obj);
        return;
    }

    // Look for edges/nodes pattern (GraphQL relay)
    if (Array.isArray(obj.edges)) {
        for (const edge of obj.edges) {
            if (edge?.node) {
                findThreadsInObject(edge.node, results);
            }
        }
    }

    for (const value of Object.values(obj)) {
        if (typeof value === 'object') {
            findThreadsInObject(value, results);
        }
    }
}

/**
 * Format a GraphQL post object into our output schema
 */
function formatGraphQLPost(post, username) {
    const text = post.caption?.text || '';
    const code = post.code || '';
    const postUrl = code ? `${BASE_URL}/@${username}/post/${code}` : '';
    const takenAt = post.taken_at ? new Date(post.taken_at * 1000).toISOString() : null;

    const mediaUrls = [];
    if (post.image_versions2?.candidates?.[0]?.url) {
        mediaUrls.push(post.image_versions2.candidates[0].url);
    }
    if (post.carousel_media) {
        for (const media of post.carousel_media) {
            if (media.image_versions2?.candidates?.[0]?.url) {
                mediaUrls.push(media.image_versions2.candidates[0].url);
            }
        }
    }
    if (post.video_versions?.[0]?.url) {
        mediaUrls.push(post.video_versions[0].url);
    }

    // Quoted post info
    let quotedPost = null;
    const quoted = post.text_post_app_info?.share_info?.quoted_post;
    if (quoted) {
        quotedPost = {
            username: quoted.user?.username || '',
            text: quoted.caption?.text || '',
            postUrl: quoted.code ? `${BASE_URL}/@${quoted.user?.username}/post/${quoted.code}` : '',
        };
    }

    return {
        username,
        postText: text,
        postUrl,
        postedAt: takenAt,
        likeCount: post.like_count || 0,
        replyCount: post.text_post_app_info?.direct_reply_count || 0,
        repostCount: post.text_post_app_info?.repost_count || post.reshare_count || 0,
        mediaUrls,
        mediaType: post.carousel_media ? 'carousel' : post.video_versions ? 'video' : mediaUrls.length > 0 ? 'image' : 'text',
        hashtags: extractHashtags(text),
        mentions: extractMentions(text),
        quotedPost,
        isReply: post.text_post_app_info?.reply_to_author ? true : false,
        isRepost: false,
    };
}

/**
 * Extract profile data from rendered DOM
 */
async function extractProfileFromDOM(page, username) {
    return page.evaluate((uname) => {
        const profile = {
            username: uname,
            displayName: '',
            bio: '',
            followerCount: 0,
            followingCount: 0,
            profilePicUrl: '',
            isVerified: false,
            linkInBio: '',
        };

        // Try meta tags first (most reliable)
        const metaTitle = document.querySelector('meta[property="og:title"]');
        if (metaTitle) {
            const titleContent = metaTitle.getAttribute('content') || '';
            // Format: "Display Name (@username) on Threads"
            const nameMatch = titleContent.match(/^(.+?)\s*\(/);
            if (nameMatch) profile.displayName = nameMatch[1].trim();
        }

        const metaDesc = document.querySelector('meta[property="og:description"]');
        if (metaDesc) {
            const descContent = metaDesc.getAttribute('content') || '';
            // Format: "123 Followers, 45 Following - Bio text here"
            const followerMatch = descContent.match(/([\d,.]+[KMB]?)\s*Followers?/i);
            const followingMatch = descContent.match(/([\d,.]+[KMB]?)\s*Following/i);
            if (followerMatch) profile.followerCount = followerMatch[1];
            if (followingMatch) profile.followingCount = followingMatch[1];

            // Bio is after the dash
            const bioMatch = descContent.match(/Following\s*[-—]\s*(.+)/);
            if (bioMatch) profile.bio = bioMatch[1].trim();
        }

        const metaImg = document.querySelector('meta[property="og:image"]');
        if (metaImg) {
            profile.profilePicUrl = metaImg.getAttribute('content') || '';
        }

        // Check for verified badge - look for SVG or verified indicators
        const verifiedBadge = document.querySelector('[data-testid="verified-badge"], svg[aria-label="Verified"]');
        if (verifiedBadge) profile.isVerified = true;

        // Also check page text for verified
        const pageText = document.body.innerText || '';
        if (pageText.includes('✓') || document.querySelector('[title="Verified"]')) {
            profile.isVerified = true;
        }

        // Try to find link in bio
        const bioLinks = document.querySelectorAll('a[href*="l.threads.net"], a[rel="me nofollow noopener noreferrer"]');
        for (const link of bioLinks) {
            const href = link.getAttribute('href') || '';
            if (href && !href.includes('threads.net/@')) {
                profile.linkInBio = link.textContent?.trim() || href;
                break;
            }
        }

        return profile;
    }, username);
}

/**
 * Extract posts from rendered DOM (fallback when GraphQL interception doesn't work)
 */
async function extractPostsFromDOM(page, username) {
    return page.evaluate((uname, baseUrl) => {
        const posts = [];
        // Threads renders posts in div containers - look for article-like structures
        // The actual selectors may vary, so we try multiple approaches

        // Approach 1: Look for post containers with text content
        const postElements = document.querySelectorAll('[data-pressable-container="true"], [role="article"], div[class*="post"]');

        for (const el of postElements) {
            const textEl = el.querySelector('[dir="auto"]');
            const text = textEl?.textContent?.trim() || '';
            if (!text && !el.querySelector('img, video')) continue;

            // Find time element
            const timeEl = el.querySelector('time');
            const timeStr = timeEl?.getAttribute('datetime') || timeEl?.textContent?.trim() || '';

            // Find engagement counts - look for spans near heart/reply/repost icons
            const spans = el.querySelectorAll('span');
            let likeCount = '0';
            let replyCount = '0';
            let repostCount = '0';

            for (const span of spans) {
                const txt = span.textContent?.trim();
                if (!txt || txt.length > 10) continue;
                const parent = span.parentElement;
                const ariaLabel = parent?.getAttribute('aria-label') || span.getAttribute('aria-label') || '';
                if (ariaLabel.toLowerCase().includes('like')) likeCount = txt;
                else if (ariaLabel.toLowerCase().includes('repl')) replyCount = txt;
                else if (ariaLabel.toLowerCase().includes('repost') || ariaLabel.toLowerCase().includes('share')) repostCount = txt;
            }

            // Find post link
            const linkEl = el.querySelector('a[href*="/post/"]');
            const postUrl = linkEl ? `${baseUrl}${linkEl.getAttribute('href')}` : '';

            // Find media
            const mediaUrls = [];
            const images = el.querySelectorAll('img:not([alt=""]):not([width="36"]):not([width="44"])');
            for (const img of images) {
                const src = img.getAttribute('src') || '';
                if (src && !src.includes('profile') && !src.includes('avatar') && src.startsWith('http')) {
                    mediaUrls.push(src);
                }
            }
            const videos = el.querySelectorAll('video source, video');
            for (const vid of videos) {
                const src = vid.getAttribute('src') || '';
                if (src) mediaUrls.push(src);
            }

            posts.push({
                username: uname,
                postText: text,
                postUrl,
                postedAt: timeStr,
                likeCount,
                replyCount,
                repostCount,
                mediaUrls,
                mediaType: videos.length > 0 ? 'video' : mediaUrls.length > 1 ? 'carousel' : mediaUrls.length === 1 ? 'image' : 'text',
            });
        }

        return posts;
    }, username, BASE_URL);
}

/**
 * Scroll down to load more posts
 */
async function autoScroll(page, maxScrolls = 20) {
    let previousHeight = 0;
    let scrollCount = 0;

    while (scrollCount < maxScrolls) {
        const currentHeight = await page.evaluate(() => document.body.scrollHeight);
        if (currentHeight === previousHeight) {
            // Try one more scroll and wait longer
            await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
            await new Promise((r) => setTimeout(r, 3000));
            const newHeight = await page.evaluate(() => document.body.scrollHeight);
            if (newHeight === currentHeight) break;
        }

        previousHeight = currentHeight;
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await new Promise((r) => setTimeout(r, SCROLL_DELAY_MS));
        scrollCount++;
    }

    return scrollCount;
}

// ======================== MAIN ========================

await Actor.init();

const input = await Actor.getInput() || {};
const {
    usernames = [],
    threadUrls = [],
    searchQuery = '',
    maxPosts = 50,
    includeReplies = false,
    includeReposts = false,
    proxyConfiguration = { useApifyProxy: true, apifyProxyGroups: ['RESIDENTIAL'] },
} = input;

// Validate input
if (usernames.length === 0 && threadUrls.length === 0 && !searchQuery) {
    throw new Error('At least one of "usernames", "threadUrls", or "searchQuery" must be provided.');
}

log.info('Threads Scraper starting', {
    usernames: usernames.length,
    threadUrls: threadUrls.length,
    searchQuery: searchQuery || '(none)',
    maxPosts,
    includeReplies,
    includeReposts,
});

const proxyConfig = await Actor.createProxyConfiguration(proxyConfiguration);

// Build request list
const requests = [];

for (const username of usernames) {
    const cleanUsername = username.replace(/^@/, '').trim();
    if (!cleanUsername) continue;
    requests.push({
        url: `${BASE_URL}/@${cleanUsername}`,
        label: 'PROFILE',
        userData: { username: cleanUsername },
    });
}

for (const url of threadUrls) {
    const trimmed = url.trim();
    if (!trimmed) continue;
    // Extract username from URL like https://www.threads.net/@username/post/CODE
    const match = trimmed.match(/@([\w.]+)/);
    requests.push({
        url: trimmed,
        label: 'SINGLE_POST',
        userData: { username: match ? match[1] : 'unknown' },
    });
}

if (searchQuery) {
    requests.push({
        url: `${BASE_URL}/search?q=${encodeURIComponent(searchQuery)}&serp_type=default`,
        label: 'SEARCH',
        userData: { searchQuery },
    });
}

let totalPostsScraped = 0;

const crawler = new PuppeteerCrawler({
    proxyConfiguration: proxyConfig,
    maxRequestRetries: 3,
    requestHandlerTimeoutSecs: 300,
    navigationTimeoutSecs: 120,
    maxConcurrency: 1, // Keep low to avoid rate limits
    preNavigationHooks: [
        async ({ page }, goToOptions) => {
            goToOptions.waitUntil = 'networkidle2';
            goToOptions.timeout = 120000;

            // Set realistic viewport and user agent
            await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });

            // Intercept GraphQL API responses via CDP
            const client = await page.createCDPSession();
            await client.send('Network.enable');

            client.on('Network.responseReceived', async (event) => {
                const { response, requestId } = event;
                const url = response.url || '';

                // Capture Threads API responses (Barcelona/GraphQL endpoints)
                if (
                    url.includes('/api/graphql') ||
                    url.includes('/ajax/') ||
                    url.includes('barcelona') ||
                    url.includes('thread') ||
                    url.includes('/graphql')
                ) {
                    try {
                        const body = await client.send('Network.getResponseBody', { requestId });
                        if (body?.body) {
                            let parsed;
                            try {
                                parsed = JSON.parse(body.body);
                            } catch {
                                // Some responses may be multi-line JSON
                                const lines = body.body.split('\n').filter((l) => l.trim());
                                for (const line of lines) {
                                    try {
                                        parsed = JSON.parse(line);
                                        break;
                                    } catch {
                                        // continue
                                    }
                                }
                            }
                            if (parsed) {
                                graphqlData.set(requestId, parsed);
                            }
                        }
                    } catch {
                        // Response body not available yet or already consumed
                    }
                }
            });
        },
    ],

    requestHandler: async ({ request, page }) => {
        const { label } = request;
        const { username } = request.userData;

        log.info(`Processing ${label}: ${request.url}`);

        // Wait for page content to load
        await page.waitForSelector('body', { timeout: 60000 });
        await new Promise((r) => setTimeout(r, 5000)); // Let React hydrate and API calls complete

        // Check for private profile or error page
        const pageContent = await page.content();
        if (pageContent.includes('This account is private') || pageContent.includes('Sorry, this page')) {
            const bodyText = await page.evaluate(() => document.body.innerText);
            if (bodyText.includes('private') || bodyText.includes('Sorry, this page')) {
                log.warning(`Profile @${username} is private or not found. Skipping.`);
                return;
            }
        }

        if (label === 'PROFILE') {
            // ---- PROFILE SCRAPING ----

            // Extract profile data
            const profileDOM = await extractProfileFromDOM(page, username);

            // Try to enrich from GraphQL data
            const graphQLUser = extractUserFromGraphQL(username);

            const profileData = {
                type: 'profile',
                username,
                displayName: graphQLUser?.full_name || profileDOM.displayName || '',
                bio: graphQLUser?.biography || profileDOM.bio || '',
                followerCount: graphQLUser?.follower_count || parseCount(profileDOM.followerCount),
                followingCount: graphQLUser?.following_count || parseCount(profileDOM.followingCount),
                profilePicUrl: graphQLUser?.profile_pic_url || graphQLUser?.hd_profile_pic_url_info?.url || profileDOM.profilePicUrl || '',
                isVerified: graphQLUser?.is_verified || profileDOM.isVerified || false,
                linkInBio: graphQLUser?.bio_links?.[0]?.url || profileDOM.linkInBio || '',
                profileUrl: `${BASE_URL}/@${username}`,
                scrapedAt: new Date().toISOString(),
            };

            await Actor.pushData(profileData);
            log.info(`Saved profile data for @${username}`, {
                followers: profileData.followerCount,
                verified: profileData.isVerified,
            });

            // ---- POSTS SCRAPING ----

            // Scroll to load posts
            const scrollsNeeded = Math.ceil(maxPosts / 5); // ~5 posts per scroll
            log.info(`Scrolling to load posts (up to ${scrollsNeeded} scrolls)...`);
            await autoScroll(page, Math.min(scrollsNeeded, 50));

            // Wait for any remaining API calls
            await new Promise((r) => setTimeout(r, 3000));

            // Try GraphQL data first (more reliable)
            let posts = extractThreadsFromGraphQL();

            if (posts.length > 0) {
                log.info(`Found ${posts.length} posts via GraphQL interception`);
                posts = posts.map((p) => formatGraphQLPost(p, username));
            } else {
                // Fallback to DOM extraction
                log.info('GraphQL interception yielded no posts, falling back to DOM extraction');
                const domPosts = await extractPostsFromDOM(page, username);
                posts = domPosts.map((p) => ({
                    ...p,
                    likeCount: parseCount(p.likeCount),
                    replyCount: parseCount(p.replyCount),
                    repostCount: parseCount(p.repostCount),
                    postedAt: parseRelativeTime(p.postedAt),
                    hashtags: extractHashtags(p.postText),
                    mentions: extractMentions(p.postText),
                    quotedPost: null,
                    isReply: false,
                    isRepost: false,
                }));
                log.info(`Found ${posts.length} posts via DOM extraction`);
            }

            // Filter based on settings
            if (!includeReplies) {
                posts = posts.filter((p) => !p.isReply);
            }
            if (!includeReposts) {
                posts = posts.filter((p) => !p.isRepost);
            }

            // Limit posts
            posts = posts.slice(0, maxPosts);

            // Add metadata and push to dataset
            for (const post of posts) {
                await Actor.pushData({
                    type: 'post',
                    ...post,
                    scrapedAt: new Date().toISOString(),
                });
            }

            // Charge for posts scraped
            if (posts.length > 0) {
                try {
                    await Actor.charge(posts.length, { eventName: 'post-scraped' });
                } catch (e) {
                    log.warning(`PPE charging failed: ${e.message}`);
                }
                totalPostsScraped += posts.length;
                log.info(`Scraped and saved ${posts.length} posts for @${username}`);
            } else {
                log.warning(`No posts found for @${username}`);
            }

            // Clear GraphQL data for next profile
            graphqlData.clear();

            // Rate limit delay
            await randomDelay();

        } else if (label === 'SINGLE_POST') {
            // ---- SINGLE POST SCRAPING ----

            await new Promise((r) => setTimeout(r, 3000));

            // Try GraphQL first
            let posts = extractThreadsFromGraphQL();

            if (posts.length > 0) {
                const post = formatGraphQLPost(posts[0], username);
                await Actor.pushData({
                    type: 'post',
                    ...post,
                    scrapedAt: new Date().toISOString(),
                });
            } else {
                // Fallback to DOM
                const domPosts = await extractPostsFromDOM(page, username);
                if (domPosts.length > 0) {
                    const post = {
                        type: 'post',
                        ...domPosts[0],
                        likeCount: parseCount(domPosts[0].likeCount),
                        replyCount: parseCount(domPosts[0].replyCount),
                        repostCount: parseCount(domPosts[0].repostCount),
                        postedAt: parseRelativeTime(domPosts[0].postedAt),
                        hashtags: extractHashtags(domPosts[0].postText),
                        mentions: extractMentions(domPosts[0].postText),
                        quotedPost: null,
                        isReply: false,
                        isRepost: false,
                        scrapedAt: new Date().toISOString(),
                    };
                    await Actor.pushData(post);
                }
            }

            try {
                await Actor.charge(1, { eventName: 'post-scraped' });
            } catch (e) {
                log.warning(`PPE charging failed: ${e.message}`);
            }
            totalPostsScraped += 1;

            graphqlData.clear();
            await randomDelay();

        } else if (label === 'SEARCH') {
            // ---- SEARCH SCRAPING ----

            log.info(`Searching for: "${request.userData.searchQuery}"`);

            // Wait for search results to load
            await new Promise((r) => setTimeout(r, 5000));

            // Check if search loaded - Threads may redirect or show different UI
            const currentUrl = page.url();
            log.info(`Search page URL: ${currentUrl}`);

            // Scroll to load more search results
            await autoScroll(page, Math.min(Math.ceil(maxPosts / 5), 30));
            await new Promise((r) => setTimeout(r, 3000));

            // Try GraphQL first
            let posts = extractThreadsFromGraphQL();

            if (posts.length > 0) {
                log.info(`Found ${posts.length} search results via GraphQL`);
                posts = posts.map((p) => {
                    const postUsername = p.user?.username || 'unknown';
                    return formatGraphQLPost(p, postUsername);
                });
            } else {
                // DOM fallback for search
                log.info('GraphQL interception yielded no search results, trying DOM');
                const domPosts = await extractPostsFromDOM(page, 'search');
                posts = domPosts.map((p) => ({
                    ...p,
                    likeCount: parseCount(p.likeCount),
                    replyCount: parseCount(p.replyCount),
                    repostCount: parseCount(p.repostCount),
                    postedAt: parseRelativeTime(p.postedAt),
                    hashtags: extractHashtags(p.postText),
                    mentions: extractMentions(p.postText),
                    quotedPost: null,
                    isReply: false,
                    isRepost: false,
                }));
                log.info(`Found ${domPosts.length} search results via DOM`);
            }

            posts = posts.slice(0, maxPosts);

            for (const post of posts) {
                await Actor.pushData({
                    type: 'post',
                    searchQuery: request.userData.searchQuery,
                    ...post,
                    scrapedAt: new Date().toISOString(),
                });
            }

            if (posts.length > 0) {
                try {
                    await Actor.charge(posts.length, { eventName: 'post-scraped' });
                } catch (e) {
                    log.warning(`PPE charging failed: ${e.message}`);
                }
                totalPostsScraped += posts.length;
            }

            graphqlData.clear();
        }
    },

    failedRequestHandler: async ({ request }) => {
        log.error(`Request failed: ${request.url}`, { error: request.errorMessages });
    },
});

await crawler.run(requests);

log.info(`Threads Scraper finished. Total posts scraped: ${totalPostsScraped}`);

await Actor.exit();
