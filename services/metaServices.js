const axios = require("axios");

// Pin a version and bump it deliberately (v25.0 is supported until mid-2028)
const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v25.0"}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cfg = () => ({
  token: process.env.META_PAGE_ACCESS_TOKEN,
  pageId: process.env.META_PAGE_ID,
  igId: process.env.META_IG_USER_ID,
});

const facebookReady = () => Boolean(cfg().token && cfg().pageId);
const instagramReady = () => Boolean(cfg().token && cfg().igId);

async function call(method, path, fields = {}, tokenOverride) {
  const token = tokenOverride || cfg().token;
  try {
    const { data } = await axios({
      method,
      url: `${GRAPH}/${path}`,
      timeout: 60000,
      ...(method === "get"
        ? { params: { ...fields, access_token: token } }
        : { data: { ...fields, access_token: token } }),
    });
    return data;
  } catch (err) {
    const e = err.response?.data?.error;
    throw new Error(
      e
        ? `Meta: ${e.error_user_msg || e.message}`
        : `Meta request failed: ${err.message}`,
    );
  }
}

/* ─── Facebook Page token ───
   Unpublished photos (needed for multi-photo posts) only work when the request
   uses a PAGE access token. If META_PAGE_ACCESS_TOKEN is actually a user or
   system-user token, exchange it for the real Page token once and cache it.
   If META_PAGE_ACCESS_TOKEN is already a Page token, this returns the same one. */

let pageTokenCache = null;

async function getPageToken() {
  if (pageTokenCache) return pageTokenCache;
  const { pageId } = cfg();
  try {
    const r = await call("get", pageId, { fields: "access_token" });
    pageTokenCache = r.access_token || cfg().token;
  } catch {
    pageTokenCache = cfg().token; // fall back to the configured token
  }
  return pageTokenCache;
}

// Instagram creates containers asynchronously. Poll until FINISHED.
async function waitForContainer(id, { tries = 12, delay = 2000 } = {}) {
  for (let i = 0; i < tries; i++) {
    const { status_code: status } = await call("get", id, {
      fields: "status_code",
    });
    if (status === "FINISHED") return;
    if (status === "ERROR" || status === "EXPIRED") {
      throw new Error(`Instagram could not process the media (${status})`);
    }
    await sleep(delay);
  }
  throw new Error(
    "Instagram is still processing the media. Try again shortly.",
  );
}

/* ─── Facebook ─── */

// 1 image -> normal photo post. 2+ images -> one multi-photo post.
async function postFacebookPhotos({ images, message }) {
  const { pageId } = cfg();
  const pageToken = await getPageToken();

  if (images.length === 1) {
    const r = await call(
      "post",
      `${pageId}/photos`,
      { url: images[0], caption: message, published: true },
      pageToken,
    );
    return r.post_id || r.id;
  }

  const ids = await Promise.all(
    images.map((url) =>
      call(
        "post",
        `${pageId}/photos`,
        { url, published: false },
        pageToken,
      ).then((r) => r.id),
    ),
  );
  const r = await call(
    "post",
    `${pageId}/feed`,
    {
      message,
      attached_media: ids.map((id) => ({ media_fbid: id })),
    },
    pageToken,
  );
  return r.id;
}

async function postFacebookVideo({ videoUrl, description }) {
  const { pageId } = cfg();
  const pageToken = await getPageToken();
  const r = await call(
    "post",
    `${pageId}/videos`,
    { file_url: videoUrl, description },
    pageToken,
  );
  return r.id;
}

/* ─── Instagram ─── */

async function publishContainer(creationId) {
  const { igId } = cfg();
  const r = await call("post", `${igId}/media_publish`, {
    creation_id: creationId,
  });
  return r.id;
}

// 1 image -> single post. 2-10 images -> carousel. Images must be JPEG.
async function postInstagramImages({ images, caption }) {
  const { igId } = cfg();
  let creationId;

  if (images.length === 1) {
    ({ id: creationId } = await call("post", `${igId}/media`, {
      image_url: images[0],
      caption,
    }));
  } else {
    const children = await Promise.all(
      images.map((image_url) =>
        call("post", `${igId}/media`, {
          image_url,
          is_carousel_item: true,
        }).then((r) => r.id),
      ),
    );
    ({ id: creationId } = await call("post", `${igId}/media`, {
      media_type: "CAROUSEL",
      children: children.join(","),
      caption,
    }));
  }

  await waitForContainer(creationId);
  return publishContainer(creationId);
}

async function postInstagramReel({ videoUrl, caption }) {
  const { igId } = cfg();
  const { id } = await call("post", `${igId}/media`, {
    media_type: "REELS",
    video_url: videoUrl,
    caption,
    share_to_feed: true,
  });
  await waitForContainer(id, { tries: 60, delay: 3000 }); // video can take minutes
  return publishContainer(id);
}

module.exports = {
  facebookReady,
  instagramReady,
  postFacebookPhotos,
  postFacebookVideo,
  postInstagramImages,
  postInstagramReel,
};
