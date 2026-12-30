import type { QueryPayload, FilterClause, OrderClause } from "./firestore-query";
import type { DbError, QueryResult } from "./types";

export type QueryExecutor = (payload: QueryPayload) => Promise<QueryResult>;
export type RpcExecutor = (
  fn: string,
  args?: Record<string, unknown>,
) => Promise<QueryResult>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class FirestoreQueryBuilder<T = any[]>
  implements PromiseLike<QueryResult<T>>
{
  private payload: QueryPayload;
  private executor: QueryExecutor;

  constructor(table: string, executor: QueryExecutor) {
    this.executor = executor;
    this.payload = {
      table,
      action: "select",
      filters: [],
      orders: [],
      limit: undefined,
      range: null,
      singleMode: null,
    };
  }

  select(
    columns = "*",
    options?: { count?: "exact" | "planned" | "estimated"; head?: boolean },
  ): this {
    this.payload.select = columns;
    if (options) {
      this.payload.selectOptions = options;
    }
    return this;
  }

  insert(values: object | object[]): this {
    this.payload.action = "insert";
    this.payload.values = values;
    return this;
  }

  update(values: object): this {
    this.payload.action = "update";
    this.payload.values = values;
    return this;
  }

  upsert(
    values: object | object[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean },
  ): this {
    this.payload.action = "upsert";
    this.payload.values = values;
    if (options) {
      this.payload.mutationOptions = options;
    }
    return this;
  }

  delete(options?: { count?: "exact" | "planned" | "estimated" }): this {
    this.payload.action = "delete";
    if (options?.count) {
      this.payload.selectOptions = {
        ...this.payload.selectOptions,
        count: options.count,
      };
    }
    return this;
  }

  eq(column: string, value: unknown): this {
    this.payload.filters.push({ type: "eq", column, value });
    return this;
  }

  neq(column: string, value: unknown): this {
    this.payload.filters.push({ type: "neq", column, value });
    return this;
  }

  gt(column: string, value: unknown): this {
    this.payload.filters.push({ type: "gt", column, value });
    return this;
  }

  gte(column: string, value: unknown): this {
    this.payload.filters.push({ type: "gte", column, value });
    return this;
  }

  lt(column: string, value: unknown): this {
    this.payload.filters.push({ type: "lt", column, value });
    return this;
  }

  lte(column: string, value: unknown): this {
    this.payload.filters.push({ type: "lte", column, value });
    return this;
  }

  like(column: string, pattern: string): this {
    this.payload.filters.push({ type: "like", column, value: pattern });
    return this;
  }

  ilike(column: string, pattern: string): this {
    this.payload.filters.push({ type: "ilike", column, value: pattern });
    return this;
  }

  is(column: string, value: unknown): this {
    this.payload.filters.push({ type: "is", column, value });
    return this;
  }

  in(column: string, values: unknown[]): this {
    this.payload.filters.push({ type: "in", column, value: values });
    return this;
  }

  contains(column: string, value: unknown): this {
    this.payload.filters.push({ type: "contains", column, value });
    return this;
  }

  not(column: string, op: string, value: unknown): this {
    const clause: FilterClause = { type: "not", column, op, value };
    this.payload.filters.push(clause);
    return this;
  }

  filter(column: string, op: string, value: unknown): this {
    const validOps = [
      "eq",
      "neq",
      "gt",
      "gte",
      "lt",
      "lte",
      "like",
      "ilike",
      "is",
      "in",
    ];
    const type = (validOps.includes(op) ? op : "eq") as FilterClause["type"];
    this.payload.filters.push({ type, column, value });
    return this;
  }

  or(expr: string): this {
    this.payload.filters.push({ type: "or", expr });
    return this;
  }

  order(
    column: string,
    options?: { ascending?: boolean; nullsFirst?: boolean },
  ): this {
    const order: OrderClause = {
      column,
      ascending: options?.ascending ?? true,
      nullsFirst: options?.nullsFirst,
    };
    this.payload.orders.push(order);
    return this;
  }

  limit(count: number): this {
    this.payload.limit = count;
    return this;
  }

  range(from: number, to: number): this {
    this.payload.range = { from, to };
    return this;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  single<S = any>(): Promise<QueryResult<S>> {
    this.payload.singleMode = "single";
    return this.execute() as unknown as Promise<QueryResult<S>>;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  maybeSingle<S = any>(): Promise<QueryResult<S | null>> {
    this.payload.singleMode = "maybeSingle";
    return this.execute() as unknown as Promise<QueryResult<S | null>>;
  }

  async execute(): Promise<QueryResult<T>> {
    try {
      const res = await this.executor(this.payload);
      return res as QueryResult<T>;
    } catch (err) {
      return {
        data: null as T,
        error: {
          message: err instanceof Error ? err.message : "Query execution failed",
        } satisfies DbError,
      };
    }
  }

  then<TResult1 = QueryResult<T>, TResult2 = never>(
    onfulfilled?:
      | ((value: QueryResult<T>) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}
