import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class PetHistory {
  constructor(file) { this.file = file; }

  get db() {
    if (this.database) return this.database;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.file);
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL');
      db.exec('CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY, session TEXT NOT NULL, request TEXT NOT NULL,'
        + ' kind TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, model TEXT NOT NULL,'
        + ' filename TEXT, mime TEXT, image BLOB, UNIQUE(session, request))');
      db.exec('CREATE INDEX IF NOT EXISTS pet_session_id ON chat(session,id)');
      this.stmts = {
        list: db.prepare('SELECT id,kind,question,answer,model,filename FROM chat WHERE session=? AND id<? ORDER BY id DESC LIMIT 40'),
        find: db.prepare('SELECT id,kind,question,answer,model,filename FROM chat WHERE session=? AND request=?'),
        latestImage: db.prepare('SELECT filename,mime,image,model FROM chat WHERE session=? AND image IS NOT NULL ORDER BY id DESC LIMIT 1'),
        imageById: db.prepare('SELECT filename,mime,image,model FROM chat WHERE session=? AND id=? AND image IS NOT NULL'),
        insert: db.prepare('INSERT INTO chat(session,request,kind,question,answer,model,filename,mime,image) VALUES(?,?,?,?,?,?,?,?,?) RETURNING id,kind,question,answer,model,filename'),
      };
      this.database = db;
      return db;
    } catch (error) { db.close(); throw error; }
  }

  list(session, before = Number.MAX_SAFE_INTEGER) {
    this.db;
    return this.stmts.list.all(session, before).reverse();
  }

  find(session, request) {
    this.db;
    return this.stmts.find.get(session, request);
  }

  image(session, id) {
    this.db;
    const row = id == null
      ? this.stmts.latestImage.get(session)
      : this.stmts.imageById.get(session, id);
    if (!row) return null;
    return { name: row.filename, mediaType: row.mime, data: Buffer.from(row.image).toString('base64'), model: row.model };
  }

  save(session, request, kind, question, answer, model, image) {
    this.db;
    return this.stmts.insert.get(session, request, kind, question, answer, model, image?.name ?? null, image?.mediaType ?? null,
      image ? Buffer.from(image.data, 'base64') : null);
  }

  close() { this.stmts = null; this.database?.close(); this.database = null; }
}
