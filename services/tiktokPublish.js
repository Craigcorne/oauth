const axios = require("axios");

const TT = "https://open.tiktokapis.com/v2";
const MAX_VIDEO_BYTES = 64 * 1024 * 1024; // single-chunk upload limit

const headers = (token) => ({
  Authorization: `Bearer ${token}`,
  "Content-Type": "application/json; charset=UTF-8",
});

const ttError = (err) => {
  const e = err.response?.data?.error;
  return new Error(
    e?.message ? `TikTok: ${e.message} (${e.code})` : `TikTok: ${err.message}`,
  );
};

// TikTok only pulls photos from a domain/URL prefix you've verified, and it
// can't verify res.cloudinary.com. Photos are served through the /media proxy
// route on your API instead (see routes/social.js).
const CLOUDINARY_IMAGE =
  /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/(.+)$/;

function toTikTokUrl(url) {
  const match = url.match(CLOUDINARY_IMAGE);
  if (!match) return url;
  const base = process.env.TIKTOK_MEDIA_BASE_URL;
  if (!base) {
    throw new Error(
      "TIKTOK_MEDIA_BASE_URL is not set. TikTok needs photo URLs from your verified domain.",
    );
  }
  return `${base.replace(/\/$/, "")}/${match[1]}`;
}

// Photo carousel -> user's TikTok inbox. Title and description pre-fill the editor.
async function uploadPhotos(token, { title, description, images }) {
  try {
    const { data } = await axios.post(
      `${TT}/post/publish/content/init/`,
      {
        post_mode: "MEDIA_UPLOAD",
        media_type: "PHOTO",
        post_info: {
          title: title.slice(0, 90),
          description: description.slice(0, 4000),
        },
        source_info: {
          source: "PULL_FROM_URL",
          photo_cover_index: 0,
          photo_images: images.slice(0, 35).map(toTikTokUrl),
        },
      },
      { headers: headers(token), timeout: 30000 },
    );
    if (data.error?.code && data.error.code !== "ok") {
      throw new Error(`TikTok: ${data.error.message} (${data.error.code})`);
    }
    return data.data.publish_id;
  } catch (err) {
    throw err.response ? ttError(err) : err;
  }
}

// Video -> user's TikTok inbox. We download it and push it with FILE_UPLOAD,
// so no domain verification is needed for video.
async function uploadVideoFromUrl(token, videoUrl) {
  try {
    const file = await axios.get(videoUrl, {
      responseType: "arraybuffer",
      maxContentLength: MAX_VIDEO_BYTES,
      timeout: 120000,
    });
    const size = file.data.byteLength;
    if (size > MAX_VIDEO_BYTES) {
      throw new Error("TikTok: video is larger than 64 MB");
    }

    const { data } = await axios.post(
      `${TT}/post/publish/inbox/video/init/`,
      {
        source_info: {
          source: "FILE_UPLOAD",
          video_size: size,
          chunk_size: size,
          total_chunk_count: 1,
        },
      },
      { headers: headers(token), timeout: 30000 },
    );
    if (data.error?.code && data.error.code !== "ok") {
      throw new Error(`TikTok: ${data.error.message} (${data.error.code})`);
    }
    const { publish_id, upload_url } = data.data;

    await axios.put(upload_url, file.data, {
      headers: {
        "Content-Type": file.headers["content-type"] || "video/mp4",
        "Content-Range": `bytes 0-${size - 1}/${size}`,
      },
      maxBodyLength: Infinity,
      timeout: 300000,
    });
    return publish_id;
  } catch (err) {
    throw err.response ? ttError(err) : err;
  }
}

module.exports = { uploadPhotos, uploadVideoFromUrl };
