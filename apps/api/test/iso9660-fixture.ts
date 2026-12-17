// Descriptor fixture for classification, not a guest filesystem image.
export function iso9660Fixture() {
  const sector = 2048;
  const rootBlock = 19;
  const blocks = rootBlock + 1;
  const image = Buffer.alloc(blocks * sector);
  const descriptor = (block: number, type: number) => {
    const offset = block * sector;
    image[offset] = type;
    image.write('CD001', offset + 1);
    image[offset + 6] = 1;
    return offset;
  };
  descriptor(16, 0);
  const pvd = descriptor(17, 1);
  descriptor(18, 255);
  image.writeUInt32LE(blocks, pvd + 80);
  image.writeUInt32BE(blocks, pvd + 84);
  image.writeUInt16LE(sector, pvd + 128);
  image.writeUInt16BE(sector, pvd + 130);
  const root = pvd + 156;
  image[root] = 34;
  image.writeUInt32LE(rootBlock, root + 2);
  image.writeUInt32BE(rootBlock, root + 6);
  image.writeUInt32LE(sector, root + 10);
  image.writeUInt32BE(sector, root + 14);
  image[root + 25] = 2;
  image.writeUInt16LE(1, root + 28);
  image.writeUInt16BE(1, root + 30);
  image[root + 32] = 1;
  image.copy(image, rootBlock * sector, root, root + 34);
  image.copy(image, rootBlock * sector + 34, root, root + 34);
  image[rootBlock * sector + 67] = 1;
  return image;
}
