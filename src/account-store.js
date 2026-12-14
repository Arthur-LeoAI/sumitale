const { createHash, randomBytes } = require("node:crypto");
const { createSnapshotStore, normalizeDatabase } = require("./storage");

const SESSION_SECONDS = 7 * 24 * 60 * 60;
const hashToken = (token) => createHash("sha256").update(token).digest("hex");

function createAccountStore(getPool) {
  async function query(sql, values) {
    return (await getPool()).query(sql, values);
  }

  async function transaction(operation) {
    const client = await (await getPool()).connect();
    try {
      await client.query("begin");
      const result = await operation(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function createSession({ id, email }, { replaceAll = false } = {}) {
    return transaction(async (client) => {
      const { rows: [account] } = await client.query(`
        insert into novel_studio.accounts (id, email) values ($1, $2)
        on conflict (id) do update set email = excluded.email
        returning suspended`, [id, email]);
      if (account.suspended) return null;
      const token = randomBytes(32).toString("base64url");
      await client.query(`delete from novel_studio.account_sessions where expires_at <= now()`);
      if (replaceAll) await client.query(`delete from novel_studio.account_sessions where account_id = $1`, [id]);
      await client.query(`insert into novel_studio.account_sessions (token_hash, account_id, expires_at)
        values ($1, $2, now() + $3 * interval '1 second')`, [hashToken(token), id, SESSION_SECONDS]);
      return token;
    });
  }

  async function findSession(token) {
    if (!token) return null;
    const { rows: [account] } = await query(`
      select a.id, a.email
      from novel_studio.account_sessions s
      join novel_studio.accounts a on a.id = s.account_id
      where s.token_hash = $1 and s.expires_at > now() and not a.suspended`, [hashToken(token)]);
    return account || null;
  }

  async function deleteSession(token) {
    if (token) await query(`delete from novel_studio.account_sessions where token_hash = $1`, [hashToken(token)]);
  }

  async function listAccounts(offset, adminUserId) {
    const { rows } = await query(`select a.id, a.email, a.created_at, a.suspended,
      coalesce(a.id = $2::uuid, false) as admin from novel_studio.accounts a
      order by a.created_at desc, a.id limit 51 offset $1`, [offset, adminUserId]);
    return { accounts: rows.slice(0, 50), hasMore: rows.length > 50 };
  }

  async function setSuspended(accountId, suspended) {
    return transaction(async (client) => {
      const { rowCount } = await client.query(`update novel_studio.accounts set suspended = $2
        where id = $1`, [accountId, suspended]);
      if (rowCount && suspended) {
        await client.query(`delete from novel_studio.account_sessions where account_id = $1`, [accountId]);
      }
      return rowCount === 1;
    });
  }

  function workspace(accountId) {
    return createSnapshotStore({
      async read() {
        const { rows: [row] } = await query(`select data from novel_studio.account_workspaces where account_id = $1`, [accountId]);
        return normalizeDatabase(row?.data);
      },
      update: (mutate) => transaction(async (client) => {
        await client.query(`insert into novel_studio.account_workspaces (account_id) values ($1) on conflict do nothing`, [accountId]);
        const { rows: [row] } = await client.query(`select data from novel_studio.account_workspaces where account_id = $1 for update`, [accountId]);
        const [snapshot, result] = await mutate(normalizeDatabase(row.data));
        await client.query(`update novel_studio.account_workspaces set data = $2 where account_id = $1`, [accountId, JSON.stringify(snapshot)]);
        return result;
      })
    });
  }

  return { createSession, deleteSession, findSession, listAccounts, setSuspended, workspace };
}

module.exports = { createAccountStore, SESSION_SECONDS };
