const photo = (byte) => Buffer.from([255, 216, 255, byte]).toString("base64");
const evidence = { documentChecked: true, documentImage: photo(1), faceImage: photo(2) };
const faceStorage = { face: { compare: async () => {} },
  storage: { saveImage: async () => {}, removeImage: async () => {} } };

module.exports = { evidence, faceStorage, photo };
