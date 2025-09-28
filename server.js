// server.js

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = 5000;
const JWT_SECRET = 'your_jwt_secret_key'; // Change to env var in prod

app.use(cors());
app.use(express.json());

// --- Connect to MongoDB ---
mongoose.connect('mongodb://localhost/socialmini', {
    useNewUrlParser: true,
    useUnifiedTopology: true
}).then(() => console.log('MongoDB connected'))
  .catch(err => console.error(err));

// --- Schemas ---

const UserSchema = new mongoose.Schema({
    username: { type: String, unique: true, required: true },
    email: { type: String, unique: true, required: true },
    passwordHash: { type: String, required: true },
    bio: String,
    followers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    following: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
}, { timestamps: true });

const PostSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    content: { type: String, required: true },
    likes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    comments: [{
        user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        content: String,
        createdAt: { type: Date, default: Date.now }
    }],
    createdAt: { type: Date, default: Date.now }
});

const User = mongoose.model('User', UserSchema);
const Post = mongoose.model('Post', PostSchema);

// --- Middleware to check auth ---

const authMiddleware = async (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ message: 'No token provided' });

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = await User.findById(decoded.id);
        if (!req.user) return res.status(401).json({ message: 'User not found' });
        next();
    } catch (err) {
        return res.status(401).json({ message: 'Invalid token' });
    }
};

// --- Routes ---

// Register
app.post('/api/register', async (req, res) => {
    const { username, email, password, bio } = req.body;
    if (!username || !email || !password) return res.status(400).json({ message: 'Missing fields' });

    const existingUser = await User.findOne({ $or: [{ username }, { email }] });
    if (existingUser) return res.status(400).json({ message: 'Username or email already exists' });

    const passwordHash = await bcrypt.hash(password, 10);

    const user = new User({ username, email, passwordHash, bio });
    await user.save();

    return res.json({ message: 'User registered successfully' });
});

// Login
app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ message: 'Missing username or password' });

    const user = await User.findOne({ username });
    if (!user) return res.status(400).json({ message: 'User not found' });

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) return res.status(400).json({ message: 'Invalid password' });

    const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '7d' });

    res.json({
        token,
        user: {
            id: user._id,
            username: user.username,
            email: user.email,
            bio: user.bio
        }
    });
});

// Get user profile
app.get('/api/users/:username', async (req, res) => {
    const user = await User.findOne({ username: req.params.username }).populate('followers').populate('following');
    if (!user) return res.status(404).json({ message: 'User not found' });

    const postCount = await Post.countDocuments({ user: user._id });

    res.json({
        username: user.username,
        bio: user.bio,
        followers: user.followers.length,
        following: user.following.length,
        postCount
    });
});

// Follow/unfollow user
app.post('/api/users/:username/follow', authMiddleware, async (req, res) => {
    const toFollow = await User.findOne({ username: req.params.username });
    if (!toFollow) return res.status(404).json({ message: 'User not found' });

    if (toFollow._id.equals(req.user._id)) {
        return res.status(400).json({ message: "You can't follow yourself" });
    }

    const isFollowing = req.user.following.includes(toFollow._id);
    if (isFollowing) {
        // Unfollow
        req.user.following.pull(toFollow._id);
        toFollow.followers.pull(req.user._id);
    } else {
        // Follow
        req.user.following.push(toFollow._id);
        toFollow.followers.push(req.user._id);
    }

    await req.user.save();
    await toFollow.save();

    res.json({ following: !isFollowing });
});

// Create post
app.post('/api/posts', authMiddleware, async (req, res) => {
    const { content } = req.body;
    if (!content) return res.status(400).json({ message: 'Content is required' });

    const post = new Post({
        user: req.user._id,
        content
    });

    await post.save();
    res.json(post);
});

// Get posts feed (all posts with user info, comments, likes count)
app.get('/api/posts', authMiddleware, async (req, res) => {
    const posts = await Post.find()
        .populate('user', 'username bio')
        .populate('comments.user', 'username')
        .sort({ createdAt: -1 });

    const result = posts.map(post => ({
        id: post._id,
        user: {
            id: post.user._id,
            username: post.user.username,
            bio: post.user.bio
        },
        content: post.content,
        createdAt: post.createdAt,
        likesCount: post.likes.length,
        likedByUser: post.likes.includes(req.user._id),
        comments: post.comments.map(c => ({
            id: c._id,
            user: {
                id: c.user._id,
                username: c.user.username
            },
            content: c.content,
            createdAt: c.createdAt
        }))
    }));

    res.json(result);
});

// Like/unlike post
app.post('/api/posts/:id/like', authMiddleware, async (req, res) => {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ message: 'Post not found' });

    const liked = post.likes.includes(req.user._id);

    if (liked) {
        post.likes.pull(req.user._id);
    } else {
        post.likes.push(req.user._id);
    }

    await post.save();
    res.json({ liked: !liked, likesCount: post.likes.length });
});

// Add comment
app.post('/api/posts/:id/comment', authMiddleware, async (req, res) => {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ message: 'Post not found' });

    const { content } = req.body;
    if (!content) return res.status(400).json({ message: 'Comment content required' });

    post.comments.push({
        user: req.user._id,
        content
    });

    await post.save();
    res.json({ message: 'Comment added' });
});

// --- Start server ---
app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
