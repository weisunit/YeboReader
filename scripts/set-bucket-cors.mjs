// Configures CORS rules on the B2 bucket via the B2 Native API
// (the S3-compatible PutBucketCors is not reliably supported by B2).
// Needed by the browser-direct pipeline: presigned PUT (upload) and
// presigned GET (reading) from the app origin.
// Usage: node --env-file=.env.local scripts/set-bucket-cors.mjs <origin> [origin...]
// Supply only the exact origins you control.
const { S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
if (!S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
  console.error("missing S3_BUCKET / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY");
  process.exit(1);
}

const origins = process.argv.slice(2);
if (
  !origins.length ||
  !origins.every((origin) => {
    if (!URL.canParse(origin)) return false;
    const url = new URL(origin);
    return (
      !origin.includes("*") &&
      origin === url.origin &&
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost"))
    );
  })
) {
  console.error("Specify exact origins, e.g. https://books.example.org or http://localhost:3000");
  process.exit(1);
}

const auth = Buffer.from(`${S3_ACCESS_KEY_ID}:${S3_SECRET_ACCESS_KEY}`).toString("base64");

// 1. authorize
const authRes = await fetch("https://api.backblazeb2.com/b2api/v3/b2_authorize_account", {
  headers: { Authorization: `Basic ${auth}` },
});
if (!authRes.ok) {
  console.error("b2_authorize_account failed:", authRes.status);
  process.exit(1);
}
const authData = await authRes.json();
// v3 nests the endpoints under apiInfo.storageApi; token/accountId stay on top level
const { apiUrl } = authData.apiInfo.storageApi;
const { accountId, authorizationToken } = authData;

async function b2Call(name, body) {
  const res = await fetch(`${apiUrl}/b2api/v3/${name}`, {
    method: "POST",
    headers: { Authorization: authorizationToken, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    console.error(`${name} failed:`, res.status);
    process.exit(1);
  }
  return res.json();
}

// 2. find the bucket
const { buckets } = await b2Call("b2_list_buckets", { accountId, bucketName: S3_BUCKET });
const bucket = buckets.find((b) => b.bucketName === S3_BUCKET);
if (!bucket) {
  console.error(`bucket "${S3_BUCKET}" not found in this account`);
  process.exit(1);
}

// 3. update corsRules (B2 native format)
const ruleName = "yeboreader-browser-access";
const corsRules = [
  ...(bucket.corsRules ?? []).filter((rule) => rule.corsRuleName !== ruleName),
  {
    corsRuleName: ruleName,
    allowedOrigins: origins,
    allowedOperations: ["s3_get", "s3_put", "s3_head"],
    exposeHeaders: ["ETag", "Accept-Ranges", "Content-Range", "Content-Length", "Content-Type"],
    allowedHeaders: ["*"],
    maxAgeSeconds: 3600,
  },
];
const updated = await b2Call("b2_update_bucket", {
  accountId,
  bucketId: bucket.bucketId,
  corsRules,
});
console.log("CORS rules applied to", S3_BUCKET);
console.log(
  "AllowedOrigins:",
  updated.corsRules?.find((rule) => rule.corsRuleName === ruleName)?.allowedOrigins?.join(", "),
);
console.log(
  "AllowedOperations:",
  updated.corsRules?.find((rule) => rule.corsRuleName === ruleName)?.allowedOperations?.join(", "),
);
