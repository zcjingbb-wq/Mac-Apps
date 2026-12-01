let database;

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("gba-pocket", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("battery");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

async function batteryTransaction(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("battery", mode);
    const request = operation(transaction.objectStore("battery"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? request.error);
  });
}

async function saveFolder(path, create = false) {
  let folder = await navigator.storage.getDirectory();
  for (const segment of path.split("/")) {
    folder = await folder.getDirectoryHandle(segment, { create });
  }
  return folder;
}

export async function readBatterySave(path) {
  if (location.protocol === "file:") {
    return (await batteryTransaction("readonly", (store) => store.get(path))) ?? null;
  }
  try {
    const folder = await saveFolder(path);
    const handle = await folder.getFileHandle("sram.bin");
    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  } catch (error) {
    if (error.name === "NotFoundError") return null;
    throw error;
  }
}

export async function writeBatterySave(path, bytes) {
  if (location.protocol === "file:") {
    await batteryTransaction("readwrite", (store) => store.put(bytes, path));
    return;
  }
  const folder = await saveFolder(path, true);
  const handle = await folder.getFileHandle("sram.bin", { create: true });
  const writer = await handle.createWritable();
  try {
    await writer.write(bytes);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

export async function removeBatterySave(path) {
  if (location.protocol === "file:") {
    await batteryTransaction("readwrite", (store) => store.delete(path));
    return;
  }
  await (await saveFolder(path)).removeEntry("sram.bin");
}
