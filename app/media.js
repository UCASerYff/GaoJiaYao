(function (root) {
  'use strict';
  const maxCharacters = 420000;

  function validatePhoto(value) {
    if (value === undefined || value === '') return '';
    if (typeof value !== 'string' || value.length > maxCharacters ||
        !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value)) {
      throw new Error('照片格式无效或超过可保存的大小。');
    }
    return value;
  }

  async function photo(file) {
    if (!file || file.size > 20 * 1024 * 1024 || !file.type.startsWith('image/')) {
      throw new Error('请选择一张不超过 20 MB 的本地图片。');
    }
    const source = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('照片无法读取。'));
      reader.readAsDataURL(file);
    });
    const image = new Image();
    image.src = source;
    try { await image.decode(); } catch { throw new Error('照片无法打开，请选择 JPG、PNG 或 WebP 图片。'); }
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('照片没有有效尺寸。');
    const canvas = document.createElement('canvas');
    for (const limit of [960, 720, 480]) {
      const scale = Math.min(1, limit / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const encoded = canvas.toDataURL('image/jpeg', 0.82);
      if (encoded.length <= maxCharacters) return validatePhoto(encoded);
    }
    throw new Error('照片无法压缩到可保存的大小。');
  }

  const media = { photo, validatePhoto };
  if (typeof module !== 'undefined' && module.exports) module.exports = media;
  else root.GaoMedia = Object.freeze(media);
})(globalThis);
