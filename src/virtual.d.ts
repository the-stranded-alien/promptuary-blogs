declare module 'virtual:posts' {
  import type { PostMeta } from './data/posts';
  const posts: PostMeta[];
  export default posts;
}
