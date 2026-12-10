import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import moment from 'moment';
import { fileExists } from './utils.js';

export interface Emote {
  url: string;
  name: string;
  ext: string;
  // the file at url never changes (7TV serves emotes as immutable)
  immutable?: boolean;
}

export interface MetaFile {
  count: number;
  modified: { [name: string]: string };
}

export function timeoutPipe(
  ins: NodeJS.ReadableStream,
  outs: NodeJS.WritableStream,
  timeout: number
): Promise<number> {
  return new Promise((resolve, reject) => {
    let size = 0;
    function timeoutFailed(): void {
      reject('read timeout');
    }
    let timer = setTimeout(timeoutFailed, timeout);
    ins.on('close', () => {
      clearTimeout(timer);
      outs.end();
      resolve(size);
    });
    ins.on('end', () => {
      clearTimeout(timer);
      outs.end();
      resolve(size);
    });

    ins.on('data', (chunk: Buffer) => {
      size += chunk.length;
      outs.write(chunk);
      clearTimeout(timer);
      timer = setTimeout(timeoutFailed, timeout);
    });
  });
}

async function readMeta(metaFilename: string): Promise<MetaFile | null> {
  if (!(await fileExists(metaFilename))) return null;
  const content = await fs.promises.readFile(metaFilename, {
    encoding: 'utf-8',
  });
  return JSON.parse(content) as MetaFile;
}

// saveChanged stores body unless the current file has the same content; a
// changed file keeps the previous one as <name>.<count><ext>. For CDNs without
// Last-Modified (7TV, Twitch), which downloadEmote used to skip entirely.
async function saveChanged(
  out: string,
  emote: Emote,
  body: Buffer,
  when: string
): Promise<boolean> {
  const file = path.join(out, `${emote.name}${emote.ext}`);
  const metaFilename = path.join(out, `${emote.name}.json`);
  const data: MetaFile = (await readMeta(metaFilename)) ?? {
    count: 0,
    modified: {},
  };

  if (await fileExists(file)) {
    const current = await fs.promises.readFile(file);
    if (current.equals(body)) return false;
    const previous =
      data.modified[emote.name] ??
      (await fs.promises.stat(file)).mtime.toUTCString();
    data.modified[`${emote.name}.${data.count}`] = previous;
    await fs.promises.rename(
      file,
      path.join(out, `${emote.name}.${data.count}${emote.ext}`)
    );
  }

  data.count = data.count + 1;
  data.modified[emote.name] = when;
  await fs.promises.writeFile(file, body);
  await fs.promises.writeFile(metaFilename, JSON.stringify(data, null, ' '));
  return true;
}

export async function downloadEmote(out: string, emote: Emote): Promise<void> {
  console.log('write', emote);
  try {
    if (
      emote.immutable &&
      (await fileExists(path.join(out, `${emote.name}${emote.ext}`)))
    ) {
      return;
    }
    const resp = await fetch(emote.url, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) {
      console.log('unable to download emote', emote, resp.status);
      return;
    }
    const modified = resp.headers.get('last-modified');
    if (modified == null) {
      const body = Buffer.from(await resp.arrayBuffer());
      const when = resp.headers.get('date') ?? new Date().toUTCString();
      if (await saveChanged(out, emote, body, when)) {
        console.log('saved', emote.name, when);
      }
      return;
    }
    const mModified = moment(modified);
    const metaFilename = path.join(out, `${emote.name}.json`);
    let data: MetaFile = {
      count: 0,
      modified: {},
    };

    if (await fileExists(metaFilename)) {
      const content = await fs.promises.readFile(metaFilename, {
        encoding: 'utf-8',
      });
      try {
        data = JSON.parse(content) as MetaFile;
        const latest = data.modified[emote.name];
        if (latest == undefined) {
          console.log('modified file corrupt');
          process.exit(1);
        }
        const mlatest = moment(latest);
        if (mlatest.isSameOrAfter(mModified)) {
          return;
        }
        data.modified[`${emote.name}.${data.count}`] = latest;
        await fs.promises.rename(
          path.join(out, `${emote.name}${emote.ext}`),
          path.join(out, `${emote.name}.${data.count}${emote.ext}`)
        );
      } catch (e) {
        console.log(e);
        // unable to parser modified file?
      }
    }

    data.count = data.count + 1;
    data.modified[emote.name] = modified;

    if (!resp.body) throw new Error('no body');
    const bufOut = fs.createWriteStream(
      path.join(out, `${emote.name}${emote.ext}`)
    );
    await timeoutPipe(resp.body, bufOut, 30 * 1000);
    await fs.promises.writeFile(metaFilename, JSON.stringify(data, null, ' '));

    console.log('modified', modified);
  } catch (e: any) {
    console.log('unable to download emote', emote, e);
  }
}
