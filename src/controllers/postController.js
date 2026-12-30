const mongoose = require('mongoose');
const Post = require('../models/Post');
const auditService = require('../services/auditService');
const apiCache = require('../utils/apiCache');

const invalidatePostCaches = () => {
  apiCache.invalidatePrefix('posts:');
  apiCache.invalidatePrefix('meta:');
};

// Helper to generate slug from title
const slugify = (text) => {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/[\s\W-]+/g, '-');
};

const escapeRegex = (str = '') => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SITE_URL = process.env.SITE_URL || 'https://dxsportz.com';

/**
 * Ensure an image URL stored on the post is always an absolute HTTPS URL.
 * - Cloudinary URLs are already absolute — pass through.
 * - Relative /uploads/... paths get prefixed with the site URL.
 * - base64 data URIs are NOT publicly accessible by crawlers; clear them.
 * - Empty/null returns empty string (meta generator will use default image).
 */
const toAbsoluteUrl = (url) => {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('data:')) return '';
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  if (url.startsWith('/')) return `${SITE_URL}${url}`;
  return `${SITE_URL}/${url}`;
};

const formatPostDoc = (doc) => {
  if (!doc) return doc;
  const p = doc.toObject ? doc.toObject() : { ...doc };
  const rawImage = p.coverImage || p.image || '';
  if (rawImage.startsWith('data:image/') && (p.slug || p._id)) {
    p.image = `/api/v1/posts/${encodeURIComponent(p.slug || String(p._id))}/image`;
  } else {
    p.image = toAbsoluteUrl(rawImage);
  }
  p.coverImage = p.image;
  p.views = Number(p.views ?? 0);
  return p;
};

// @desc    Get all blog posts (Public)
// @route   GET /api/v1/posts
// @access  Public
const getPosts = async (req, res, next) => {
  try {
    const { category, tag, search, status, fields, page = 1, limit = 100 } = req.query;

    // Public users only see published posts unless authenticated admin/editor explicitly asks for drafts
    const effectiveStatus = (status && (req.user?.role === 'admin' || req.user?.role === 'editor'))
      ? status
      : 'published';

    const numericLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
    const numericPage = Math.max(Number(page) || 1, 1);
    const skip = (numericPage - 1) * numericLimit;

    const cacheKey = `posts:list:${category || ''}:${tag || ''}:${search || ''}:${effectiveStatus}:${fields || ''}:${numericPage}:${numericLimit}`;

    const payload = await apiCache.getOrSet(cacheKey, 25000, async () => {
      const andConditions = [];
      if (category) {
        const catRegex = new RegExp(`^${escapeRegex(category.trim())}$`, 'i');
        andConditions.push({
          $or: [{ category: catRegex }, { tags: catRegex }]
        });
      }
      if (tag) {
        andConditions.push({ tags: new RegExp(`^${escapeRegex(tag.trim())}$`, 'i') });
      }

      if (search) {
        const searchRegex = new RegExp(search, 'i');
        andConditions.push({
          $or: [
            { title: searchRegex },
            { summary: searchRegex },
            { content: searchRegex }
          ]
        });
      }

      const query = { status: effectiveStatus };
      if (andConditions.length === 1) {
        Object.assign(query, andConditions[0]);
      } else if (andConditions.length > 1) {
        query.$and = andConditions;
      }

      let dbQuery = Post.find(query)
        .populate('author', 'name email avatar')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(numericLimit);

      if (fields === 'summary') {
        dbQuery = dbQuery.select('-content');
      }

      const rawPosts = await dbQuery.lean();
      const posts = rawPosts.map(formatPostDoc);
      const needsExactTotal = !(numericPage === 1 && rawPosts.length < numericLimit);
      const total = needsExactTotal ? await Post.countDocuments(query) : posts.length;

      return {
        success: true,
        count: posts.length,
        total,
        page: numericPage,
        totalPages: Math.ceil(total / numericLimit),
        posts
      };
    });

    res.status(200).json(payload);
  } catch (error) {
    next(error);
  }
};

// @desc    Get single post by slug (Public)
// @route   GET /api/v1/posts/:slug
// @access  Public
const getPostBySlug = async (req, res, next) => {
  try {
    const cleanSlug = (req.params.slug || '').trim();
    const post = await apiCache.getOrSet(`posts:slug:${cleanSlug.toLowerCase()}`, 30000, async () => {
      let rawPost = await Post.findOne({ slug: cleanSlug.toLowerCase() })
        .populate('author', 'name email avatar')
        .lean();

      if (!rawPost) {
        const lookupConditions = [
          { slug: new RegExp(`^${escapeRegex(cleanSlug)}$`, 'i') }
        ];
        if (mongoose.isValidObjectId(cleanSlug)) {
          lookupConditions.push({ _id: cleanSlug });
        }

        rawPost = await Post.findOne({ $or: lookupConditions })
          .populate('author', 'name email avatar')
          .lean();
      }

      return rawPost ? formatPostDoc(rawPost) : null;
    });

    if (!post) {
      return res.status(404).json({
        success: false,
        message: 'Blog post not found'
      });
    }

    res.status(200).json({
      success: true,
      post
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Serve article cover image (decodes data URI images or redirects remote/upload URLs)
// @route   GET /api/v1/posts/:slug/image
// @route   GET /og/post/:slug
// @access  Public
const getPostImage = async (req, res, next) => {
  try {
    const cleanSlug = decodeURIComponent(req.params.slug || '').trim();
    if (!cleanSlug) {
      return res.redirect(302, '/og-default.png');
    }

    const cached = await apiCache.getOrSet(`posts:img:${cleanSlug.toLowerCase()}`, 3600000, async () => {
      const lookupConditions = [
        { slug: new RegExp(`^${escapeRegex(cleanSlug)}$`, 'i') }
      ];
      if (mongoose.isValidObjectId(cleanSlug)) {
        lookupConditions.push({ _id: cleanSlug });
      }

      const rawPost = await Post.findOne({ $or: lookupConditions })
        .select('coverImage image slug')
        .lean();

      const raw = String(rawPost?.coverImage || rawPost?.image || '').trim();
      if (!raw) return { redirect: '/og-default.png' };

      const dataMatch = raw.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/s);
      if (dataMatch) {
        return {
          mime: dataMatch[1],
          buf: Buffer.from(dataMatch[2], 'base64')
        };
      }

      if (raw.startsWith('http://')) {
        return { redirect: `https://${raw.slice(7)}` };
      }
      if (raw.startsWith('https://')) {
        return { redirect: raw };
      }
      return { redirect: raw.startsWith('/') ? raw : `/${raw}` };
    });

    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');

    if (!cached || cached.redirect) {
      return res.redirect(302, cached?.redirect || '/og-default.png');
    }

    res.set('Content-Type', cached.mime);
    res.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    return res.status(200).send(cached.buf);
  } catch (error) {
    next(error);
  }
};

// @desc    Record a single view for a published post (atomic $inc)
// @route   POST /api/v1/posts/:slug/view
// @access  Public
const incrementPostView = async (req, res, next) => {
  try {
    const cleanSlug = (req.params.slug || '').trim();
    if (!cleanSlug) {
      return res.status(400).json({ success: false, message: 'Post identifier is required' });
    }

    const lookupConditions = [
      { slug: new RegExp(`^${escapeRegex(cleanSlug)}$`, 'i') }
    ];
    if (mongoose.isValidObjectId(cleanSlug)) {
      lookupConditions.push({ _id: cleanSlug });
    }

    const updatedPost = await Post.findOneAndUpdate(
      { $or: lookupConditions },
      { $inc: { views: 1 } },
      { returnDocument: 'after' }
    );

    if (!updatedPost) {
      return res.status(404).json({
        success: false,
        message: 'Blog post not found'
      });
    }

    invalidatePostCaches();

    res.status(200).json({
      success: true,
      slug: updatedPost.slug,
      views: Number(updatedPost.views ?? 0)
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Create new post
// @route   POST /api/v1/posts
// @access  Private (Admin, Editor)
const createPost = async (req, res, next) => {
  try {
    const { title, summary, content, coverImage, image, category, tags, status } = req.body;

    if (!title || !content) {
      return res.status(400).json({
        success: false,
        message: 'Title and content are required'
      });
    }

    let baseSlug = slugify(title);
    let slug = baseSlug;
    let counter = 1;

    while (await Post.findOne({ slug })) {
      slug = `${baseSlug}-${counter++}`;
    }

    const finalImage = coverImage || image || '';
    const normalizedTags = Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean)
      : tags
        ? String(tags).split(',').map((t) => t.trim()).filter(Boolean)
        : [];

    const newPost = await Post.create({
      title,
      slug,
      summary: summary || '',
      content,
      coverImage: finalImage,
      category: category || 'NEWS',
      tags: normalizedTags,
      author: req.user._id,
      status: status || 'published'
    });

    const post = formatPostDoc(newPost);
    invalidatePostCaches();

    await auditService.logActivity({
      userId: req.user._id,
      action: 'CREATE_POST',
      targetEntity: 'Post',
      targetId: post._id,
      details: { title: post.title, slug: post.slug, category: post.category },
      req
    });

    res.status(201).json({
      success: true,
      message: 'Post created successfully',
      post
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update post
// @route   PUT /api/v1/posts/:id
// @access  Private (Admin, Editor)
const updatePost = async (req, res, next) => {
  try {
    const { id } = req.params;
    let post = await Post.findById(id);

    if (!post) {
      return res.status(404).json({
        success: false,
        message: 'Post not found'
      });
    }

    // Role check: Editor can update their own post, Admin can update any post
    if (req.user.role !== 'admin' && post.author.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to update this post'
      });
    }

    const { title, summary, content, coverImage, image, category, tags, status } = req.body;

    if (title && title !== post.title) {
      post.title = title;
      let baseSlug = slugify(title);
      let slug = baseSlug;
      let counter = 1;
      while (await Post.findOne({ slug, _id: { $ne: post._id } })) {
        slug = `${baseSlug}-${counter++}`;
      }
      post.slug = slug;
    }

    if (summary !== undefined) post.summary = summary;
    if (content !== undefined) post.content = content;
    if (coverImage !== undefined || image !== undefined) {
      post.coverImage = coverImage || image || post.coverImage;
    }
    if (category !== undefined) post.category = category;
    if (status !== undefined) post.status = status;
    if (tags !== undefined) {
      post.tags = Array.isArray(tags)
        ? tags.map((t) => String(t).trim()).filter(Boolean)
        : tags
          ? String(tags).split(',').map((t) => t.trim()).filter(Boolean)
          : [];
    }

    await post.save();
    invalidatePostCaches();

    await auditService.logActivity({
      userId: req.user._id,
      action: 'UPDATE_POST',
      targetEntity: 'Post',
      targetId: post._id,
      details: { title: post.title, updatedByRole: req.user.role },
      req
    });

    res.status(200).json({
      success: true,
      message: 'Post updated successfully',
      post: formatPostDoc(post)
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete post
// @route   DELETE /api/v1/posts/:id
// @access  Private (Admin, Editor if owner)
const deletePost = async (req, res, next) => {
  try {
    const { id } = req.params;
    const post = await Post.findById(id);

    if (!post) {
      return res.status(404).json({
        success: false,
        message: 'Post not found'
      });
    }

    // Role check: Admin can delete any post. Editor can only delete their own post
    if (req.user.role !== 'admin' && post.author.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Only Admins can delete any post. Editors can only delete their own posts.'
      });
    }

    await Post.findByIdAndDelete(id);
    invalidatePostCaches();

    await auditService.logActivity({
      userId: req.user._id,
      action: 'DELETE_POST',
      targetEntity: 'Post',
      targetId: id,
      details: { postTitle: post.title, deletedByRole: req.user.role },
      req
    });

    res.status(200).json({
      success: true,
      message: 'Post deleted successfully'
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getPosts,
  getPostBySlug,
  getPostImage,
  incrementPostView,
  createPost,
  updatePost,
  deletePost
};
