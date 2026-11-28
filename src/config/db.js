const mongoose = require('mongoose');
const config = require('./index');

const connectDB = async () => {
  mongoose.connection.on('error', (err) => {
    console.error('MongoDB connection error:', err.message);
  });
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 10000 });
  console.log('MongoDB connected');
};

const disconnectDB = async () => {
  await mongoose.connection.close();
};

const isDBReady = () => mongoose.connection.readyState === 1;

module.exports = { connectDB, disconnectDB, isDBReady };
