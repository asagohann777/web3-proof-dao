declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    DAO_OWNER_EMAIL?: string;
    BUCKET?: R2Bucket;
  }
}
