import { getCollection, getEntries } from 'astro:content'
import { filterVisibleRelatedPosts } from './bookshelf-filters.js'

export async function getAllBooks() {
  const books = await getCollection('bookshelf')
  return books
    .filter((book) => !book.data.draft)
    .sort((a, b) => {
      const dateA =
        a.data.finishedDate?.valueOf() ?? a.data.startedDate?.valueOf() ?? 0
      const dateB =
        b.data.finishedDate?.valueOf() ?? b.data.startedDate?.valueOf() ?? 0
      if (dateB !== dateA) return dateB - dateA
      return a.data.title.localeCompare(b.data.title)
    })
}

export async function getBooksByStatus(status) {
  const books = await getAllBooks()
  return books.filter((book) => book.data.status === status)
}

export async function getBooksForPost(postId) {
  const books = await getAllBooks()
  return books.filter((book) =>
    book.data.relatedPosts?.some((ref) =>
      typeof ref === 'string' ? ref === postId : ref?.id === postId,
    ),
  )
}

export async function getRelatedPostsForBook(book) {
  const refs = book?.data?.relatedPosts
  if (!refs || refs.length === 0) return []
  const posts = await getEntries(refs)
  return filterVisibleRelatedPosts(posts)
}
