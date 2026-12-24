function errorHandler(err, req, res, next) {
  let statusCode = err.statusCode || (err.name === 'ZodError' ? 422 : 500);
  const isApi = req.path.startsWith('/api/');

  let message = err.message || 'Internal Server Error';
  let code = err.code || 'ERROR';
  let details = null;

  if (err.name === 'ZodError') {
    message = 'Validation failed';
    details = err.errors.map((e) => ({ path: e.path.join('.'), message: e.message }));
  } else if (err.code === 'P2002') {
    statusCode = 409;
    code = 'DUPLICATE_RECORD';
    const fields = Array.isArray(err.meta?.target) ? err.meta.target.join(', ') : err.meta?.target || 'unique field';
    message = `A record with this ${fields} already exists.`;
  } else if (err.code === 'P2025') {
    statusCode = 404;
    code = 'NOT_FOUND';
    message = 'Requested record was not found.';
  }

  if (statusCode >= 500 && process.env.NODE_ENV !== 'test') {
    console.error('[ERROR]', req.method, req.path, err);
  }

  if (isApi) {
    return res.status(statusCode).json({
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    });
  }

  return res.status(statusCode).render('pages/error', {
    title: statusCode === 404 ? 'Page Not Found' : 'Something went wrong',
    statusCode,
    message,
  });
}

function notFoundHandler(req, res) {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found` } });
  }
  return res.status(404).render('pages/error', {
    title: 'Page Not Found',
    statusCode: 404,
    message: 'The page you are looking for does not exist.',
  });
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

module.exports = { errorHandler, notFoundHandler, asyncHandler };
