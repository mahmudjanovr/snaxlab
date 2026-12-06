export function filterVisibleRelatedPosts(posts = []) {
  return posts.filter((post) => post && !post.data?.draft && !post.data?.archived)
}
