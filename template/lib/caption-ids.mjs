export function withCaptionIds(scene, captions, existing = []) {
  const sceneCaptions = existing.filter(caption => caption.scene === scene);
  const used = new Set(sceneCaptions.map(caption => caption.id));
  let next = sceneCaptions.length;
  return captions.map(caption => {
    let id = caption.id;
    if (!id) {
      do { id = `${scene}:${++next}`; } while (used.has(id));
    } else {
      next++;
    }
    used.add(id);
    return {
      id,
      scene,
      from: caption.from,
      to: Number.isFinite(caption.to) ? caption.to : null,
      text: caption.text,
    };
  });
}
