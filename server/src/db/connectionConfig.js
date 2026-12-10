import 'dotenv/config';

/**
 * Direct (non-pool) MySQL connection config shared by the migration runner
 * and demo reset. Extracted from demoReset.js (Slice 7 review) so production
 * tooling does not depend on the demo module, with TLS parity with pool.js:
 * `?ssl=` on MYSQL_URL, TiDB Cloud hosts, or MYSQL_SSL=true all enable TLS.
 */
export function getDirectConnectionConfig() {
  const url = process.env.MYSQL_URL?.trim();
  if (url?.startsWith('mysql://')) {
    const parsed = new URL(url);
    let ssl;
    const sslParam = parsed.searchParams.get('ssl');
    if (sslParam) {
      try {
        ssl = JSON.parse(sslParam);
      } catch {
        ssl = sslParam === 'true' ? {} : undefined;
      }
    } else if (parsed.hostname.includes('tidbcloud.com') || process.env.MYSQL_SSL === 'true') {
      ssl = { minVersion: 'TLSv1.2', rejectUnauthorized: true };
    }

    return {
      host: parsed.hostname,
      port: Number(parsed.port || 3306),
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: parsed.pathname.replace(/^\//, ''),
      ssl,
    };
  }

  const host = process.env.MYSQLHOST?.trim() || process.env.DB_HOST?.trim() || 'localhost';
  const ssl =
    host.includes('tidbcloud.com') || process.env.MYSQL_SSL === 'true'
      ? { minVersion: 'TLSv1.2', rejectUnauthorized: true }
      : undefined;

  return {
    host,
    port: Number(process.env.MYSQLPORT || process.env.DB_PORT || 3306),
    user: process.env.MYSQLUSER?.trim() || process.env.DB_USER?.trim() || 'root',
    password: process.env.MYSQLPASSWORD ?? process.env.DB_PASSWORD ?? '',
    database: process.env.MYSQLDATABASE?.trim() || process.env.DB_NAME?.trim() || 'nomnom',
    ssl,
  };
}
