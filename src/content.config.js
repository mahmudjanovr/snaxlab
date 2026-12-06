import { glob } from 'astro/loaders';
import { defineCollection, reference, z } from 'astro:content';
const blog = defineCollection({
    loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/blog' }),
    schema: ({ image }) => z.object({
        title: z.string(),
        description: z.string(),
        date: z.coerce.date(),
        order: z.number().optional(),
        image: image().optional(),
        tags: z.array(z.string()).optional(),
        authors: z.array(z.string()).optional(),
        draft: z.boolean().optional(),
        archived: z.boolean().optional(),
        lang: z.literal('uz').default('uz'),
    }),
});
const authors = defineCollection({
    loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/authors' }),
    schema: z.object({
        name: z.string(),
        pronouns: z.string().optional(),
        avatar: z.string().url().or(z.string().startsWith('/')),
        bio: z.string().optional(),
        mail: z.string().email().optional(),
        website: z.string().url().optional(),
        twitter: z.string().url().optional(),
        github: z.string().url().optional(),
        linkedin: z.string().url().optional(),
        discord: z.string().url().optional(),
    }),
});
const projects = defineCollection({
    loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/projects' }),
    schema: ({ image }) => z.object({
        name: z.string(),
        description: z.string(),
        tags: z.array(z.string()),
        image: image(),
        link: z.string().url(),
        startDate: z.coerce.date().optional(),
        endDate: z.coerce.date().optional(),
    }),
});
const bookshelf = defineCollection({
    loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/bookshelf' }),
    schema: ({ image }) => z.object({
        title: z.string(),
        author: z.string(),
        cover: image().or(z.string().url()).optional(),
        status: z.enum(['read', 'reading', 'want-to-read']),
        startedDate: z.coerce.date().optional(),
        finishedDate: z.coerce.date().optional(),
        publishedYear: z.number().int().optional(),
        reflection: z.string().optional(),
        quotes: z.array(z.object({
            text: z.string(),
            note: z.string().optional(),
            page: z.string().optional(),
        })).optional(),
        relatedPosts: z.array(reference('blog')).optional(),
        tags: z.array(z.string()).optional(),
        lang: z.literal('uz').default('uz'),
        draft: z.boolean().optional(),
    }),
});
export const collections = { blog, authors, projects, bookshelf };
