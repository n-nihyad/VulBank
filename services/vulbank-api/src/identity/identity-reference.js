/** Return the photo captured at the counter used for face comparisons. */
function referencePhotoPath(profile) {
  const data = profile && typeof profile.data === "function" ? profile.data() : profile;
  if (!data) return null;
  return data.ekycReferencePhotoPath || null;
}

module.exports = referencePhotoPath;
