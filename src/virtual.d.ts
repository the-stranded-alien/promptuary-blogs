declare module 'virtual:posts' {
  import type { PostMeta } from './data/posts';
  const posts: PostMeta[];
  export default posts;
}
declare module 'virtual:post-details' {
  import type { PostDetails } from './data/posts';
  const details: Record<string, PostDetails>;
  export default details;
}
