/** Small Drizzle read double for audit rollback tests. Production permission
 * checks run normally, including the direct-session and actor row locks. */
type Schema = typeof import("@workspace/db");
type FixtureRow = Record<string, unknown>;

export function mutationSelect(schema: Schema, read: (table: unknown, projection?: Record<string, unknown>) => FixtureRow[]) {
  return (projection?: Record<string, unknown>) => ({
    from: (table: unknown) => {
      const actor = { id: 7, role: "super_admin", isActive: true, deletedAt: null,
        branchId: null, managingAgentId: null, email: "admin@example.test" };
      let lock: string | undefined;
      const rows = () => {
        if (table === schema.usersTable && !projection && lock === "share") return [actor];
        if (table === schema.sessionsTable && lock === "share") return [{
          userId: actor.id, expire: new Date(Date.now() + 60_000),
          sess: { user: actor, issued_at: Date.now() - 100 },
        }];
        if (table === schema.branchesTable && lock === "share") return [{ id: 1 }];
        return read(table, projection);
      };
      const query = {
        where: () => query, innerJoin: () => query, orderBy: () => query, limit: () => query, groupBy: () => query,
        for: (value: string) => { lock = value; return query; },
        then: (resolve: (rows: FixtureRow[]) => unknown, reject: (err: unknown) => unknown) =>
          Promise.resolve().then(rows).then(resolve, reject),
      };
      return query;
    },
  });
}
