#define NAPI_VERSION 8
#include <node_api.h>
#include <zlib.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <queue>
#include <string>
#include <utility>
#include <vector>

namespace {

inline float ReadFloatUnaligned(const uint8_t* ptr) {
  float v;
  std::memcpy(&v, ptr, sizeof(float));
  return v;
}

inline void WriteU32BE(uint8_t* dst, uint32_t v) {
  dst[0] = static_cast<uint8_t>((v >> 24) & 0xff);
  dst[1] = static_cast<uint8_t>((v >> 16) & 0xff);
  dst[2] = static_cast<uint8_t>((v >> 8) & 0xff);
  dst[3] = static_cast<uint8_t>(v & 0xff);
}

inline bool CheckOk(napi_status status) {
  return status == napi_ok;
}

bool GetByteSlice(napi_env env, napi_value val, const uint8_t** data, size_t* len) {
  bool is_buf = false;
  if (CheckOk(napi_is_buffer(env, val, &is_buf)) && is_buf) {
    void* raw = nullptr;
    if (!CheckOk(napi_get_buffer_info(env, val, &raw, len))) return false;
    *data = static_cast<const uint8_t*>(raw);
    return true;
  }
  bool is_ta = false;
  if (CheckOk(napi_is_typedarray(env, val, &is_ta)) && is_ta) {
    napi_typedarray_type type;
    size_t count = 0;
    void* raw = nullptr;
    napi_value ab;
    size_t byte_offset = 0;
    if (!CheckOk(napi_get_typedarray_info(env, val, &type, &count, &raw, &ab, &byte_offset))) {
      return false;
    }
    size_t elem_size = 1;
    switch (type) {
      case napi_int16_array:
      case napi_uint16_array:
        elem_size = 2;
        break;
      case napi_int32_array:
      case napi_uint32_array:
      case napi_float32_array:
        elem_size = 4;
        break;
      case napi_float64_array:
      case napi_bigint64_array:
      case napi_biguint64_array:
        elem_size = 8;
        break;
      default:
        elem_size = 1;
        break;
    }
    *data = static_cast<const uint8_t*>(raw);
    *len = count * elem_size;
    return true;
  }
  return false;
}

bool GetFloat32Slice(napi_env env, napi_value val, const float** data, size_t* count) {
  bool is_ta = false;
  if (!CheckOk(napi_is_typedarray(env, val, &is_ta)) || !is_ta) return false;
  napi_typedarray_type type;
  void* raw = nullptr;
  napi_value ab;
  size_t byte_offset = 0;
  if (!CheckOk(napi_get_typedarray_info(env, val, &type, count, &raw, &ab, &byte_offset))) {
    return false;
  }
  if (type != napi_float32_array) return false;
  *data = static_cast<const float*>(raw);
  return true;
}

bool GetUtf8String(napi_env env, napi_value val, std::string* out) {
  size_t len = 0;
  if (!CheckOk(napi_get_value_string_utf8(env, val, nullptr, 0, &len))) return false;
  out->resize(len);
  if (len > 0) {
    size_t written = 0;
    if (!CheckOk(napi_get_value_string_utf8(env, val, out->data(), len + 1, &written))) {
      return false;
    }
    out->resize(written);
  }
  return true;
}

const int8_t* GetB64Table() {
  static int8_t table[256];
  static bool initialized = false;
  if (!initialized) {
    std::memset(table, -1, sizeof(table));
    for (int i = 'A'; i <= 'Z'; ++i) table[i] = static_cast<int8_t>(i - 'A');
    for (int i = 'a'; i <= 'z'; ++i) table[i] = static_cast<int8_t>(i - 'a' + 26);
    for (int i = '0'; i <= '9'; ++i) table[i] = static_cast<int8_t>(i - '0' + 52);
    table[static_cast<uint8_t>('+')] = 62;
    table[static_cast<uint8_t>('/')] = 63;
    table[static_cast<uint8_t>('-')] = 62;
    table[static_cast<uint8_t>('_')] = 63;
    initialized = true;
  }
  return table;
}

bool DecodeBase64Into(const std::string& input, std::vector<uint8_t>* out) {
  out->clear();
  if (input.empty()) return false;
  out->reserve((input.size() * 3) / 4);
  const int8_t* tbl = GetB64Table();
  uint32_t acc = 0;
  int bits = 0;
  for (unsigned char ch : input) {
    if (ch == '=') break;
    if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') continue;
    int8_t val = tbl[ch];
    if (val < 0) return false;
    acc = (acc << 6) | static_cast<uint32_t>(val);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out->push_back(static_cast<uint8_t>((acc >> bits) & 0xff));
    }
  }
  return !out->empty();
}

inline double DotProductUnalignedF32(const float* a, const uint8_t* b_bytes, size_t len) {
  double s0 = 0.0, s1 = 0.0, s2 = 0.0, s3 = 0.0;
  size_t i = 0;
  for (; i + 4 <= len; i += 4) {
    s0 += static_cast<double>(a[i]) * static_cast<double>(ReadFloatUnaligned(b_bytes + i * 4));
    s1 += static_cast<double>(a[i + 1]) * static_cast<double>(ReadFloatUnaligned(b_bytes + (i + 1) * 4));
    s2 += static_cast<double>(a[i + 2]) * static_cast<double>(ReadFloatUnaligned(b_bytes + (i + 2) * 4));
    s3 += static_cast<double>(a[i + 3]) * static_cast<double>(ReadFloatUnaligned(b_bytes + (i + 3) * 4));
  }
  double dot = (s0 + s1) + (s2 + s3);
  for (; i < len; ++i) {
    dot += static_cast<double>(a[i]) * static_cast<double>(ReadFloatUnaligned(b_bytes + i * 4));
  }
  return dot;
}

inline double DotProductF32(const float* a, const float* b, size_t len) {
  double s0 = 0.0, s1 = 0.0, s2 = 0.0, s3 = 0.0;
  size_t i = 0;
  for (; i + 4 <= len; i += 4) {
    s0 += static_cast<double>(a[i]) * static_cast<double>(b[i]);
    s1 += static_cast<double>(a[i + 1]) * static_cast<double>(b[i + 1]);
    s2 += static_cast<double>(a[i + 2]) * static_cast<double>(b[i + 2]);
    s3 += static_cast<double>(a[i + 3]) * static_cast<double>(b[i + 3]);
  }
  double dot = (s0 + s1) + (s2 + s3);
  for (; i < len; ++i) {
    dot += static_cast<double>(a[i]) * static_cast<double>(b[i]);
  }
  return dot;
}

inline void NormalizeInPlace(float* arr, size_t len) {
  double s0 = 0.0, s1 = 0.0, s2 = 0.0, s3 = 0.0;
  size_t i = 0;
  for (; i + 4 <= len; i += 4) {
    double v0 = arr[i], v1 = arr[i + 1], v2 = arr[i + 2], v3 = arr[i + 3];
    s0 += v0 * v0;
    s1 += v1 * v1;
    s2 += v2 * v2;
    s3 += v3 * v3;
  }
  double sum_sq = (s0 + s1) + (s2 + s3);
  for (; i < len; ++i) {
    double v = arr[i];
    sum_sq += v * v;
  }
  double norm = std::sqrt(sum_sq);
  if (norm > 1e-12) {
    float inv = static_cast<float>(1.0 / norm);
    for (size_t j = 0; j < len; ++j) {
      arr[j] *= inv;
    }
  }
}

napi_value CreateFloat32ArrayCopy(napi_env env, const float* src, size_t count) {
  size_t byte_len = count * sizeof(float);
  void* data = nullptr;
  napi_value ab = nullptr;
  napi_create_arraybuffer(env, byte_len, &data, &ab);
  if (byte_len > 0 && src != nullptr && data != nullptr) {
    std::memcpy(data, src, byte_len);
  }
  napi_value ta = nullptr;
  napi_create_typedarray(env, napi_float32_array, count, ab, 0, &ta);
  return ta;
}

// 1. version() -> string
napi_value Version(napi_env env, napi_callback_info /*info*/) {
  napi_value out = nullptr;
  napi_create_string_utf8(env, "ksb-core-cpp/1.0.0", NAPI_AUTO_LENGTH, &out);
  return out;
}

// 2. normalizeVectorL2(input: Float32Array | number[]) -> Float32Array
napi_value NormalizeVectorL2(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 1) {
    napi_throw_type_error(env, nullptr, "normalizeVectorL2 expects 1 argument");
    return nullptr;
  }

  const float* f32 = nullptr;
  size_t count = 0;
  if (GetFloat32Slice(env, args[0], &f32, &count)) {
    std::vector<float> buf(count);
    for (size_t i = 0; i < count; ++i) {
      buf[i] = std::isfinite(f32[i]) ? f32[i] : 0.0f;
    }
    NormalizeInPlace(buf.data(), count);
    return CreateFloat32ArrayCopy(env, buf.data(), count);
  }

  bool is_arr = false;
  if (CheckOk(napi_is_array(env, args[0], &is_arr)) && is_arr) {
    uint32_t len = 0;
    napi_get_array_length(env, args[0], &len);
    std::vector<float> buf(len);
    for (uint32_t i = 0; i < len; ++i) {
      napi_value elem = nullptr;
      double d = 0.0;
      if (CheckOk(napi_get_element(env, args[0], i, &elem)) &&
          CheckOk(napi_get_value_double(env, elem, &d)) &&
          std::isfinite(d)) {
        buf[i] = static_cast<float>(d);
      } else {
        buf[i] = 0.0f;
      }
    }
    NormalizeInPlace(buf.data(), len);
    return CreateFloat32ArrayCopy(env, buf.data(), len);
  }

  napi_throw_type_error(env, nullptr, "normalizeVectorL2 expects Float32Array or number[]");
  return nullptr;
}

// 3. cosineSimilarityNormalized(a: Float32Array, b: Float32Array) -> number
napi_value CosineSimilarityNormalized(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  double result = 0.0;
  if (argc >= 2) {
    const float* a = nullptr;
    const float* b = nullptr;
    size_t la = 0, lb = 0;
    if (GetFloat32Slice(env, args[0], &a, &la) &&
        GetFloat32Slice(env, args[1], &b, &lb) &&
        la > 0 && la == lb) {
      double dot = DotProductF32(a, b, la);
      if (std::isfinite(dot)) {
        if (dot > 1.0) dot = 1.0;
        if (dot < -1.0) dot = -1.0;
        result = dot;
      }
    }
  }
  napi_value out = nullptr;
  napi_create_double(env, result, &out);
  return out;
}

struct ScoredIndex {
  int32_t index;
  double score;
};

struct MinHeapCmp {
  bool operator()(const ScoredIndex& a, const ScoredIndex& b) const {
    if (a.score != b.score) return a.score > b.score;
    return a.index < b.index;
  }
};

// 4. batchCosineTopK(query: Float32Array, candidatesB64: string[], minScore: number, topK: number)
napi_value BatchCosineTopK(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value args[4];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 4) {
    napi_throw_type_error(env, nullptr, "batchCosineTopK expects 4 arguments");
    return nullptr;
  }

  const float* query = nullptr;
  size_t q_len = 0;
  if (!GetFloat32Slice(env, args[0], &query, &q_len)) {
    napi_throw_type_error(env, nullptr, "query must be a Float32Array");
    return nullptr;
  }
  bool is_arr = false;
  if (!CheckOk(napi_is_array(env, args[1], &is_arr)) || !is_arr) {
    napi_throw_type_error(env, nullptr, "candidatesB64 must be an array");
    return nullptr;
  }
  double min_score = 0.0;
  int32_t top_k = 0;
  napi_get_value_double(env, args[2], &min_score);
  napi_get_value_int32(env, args[3], &top_k);

  uint32_t cand_count = 0;
  napi_get_array_length(env, args[1], &cand_count);

  std::vector<ScoredIndex> results;
  if (q_len > 0 && cand_count > 0) {
    const size_t expected_bytes = q_len * sizeof(float);
    std::vector<uint8_t> decode_buf;
    std::string b64;
    std::priority_queue<ScoredIndex, std::vector<ScoredIndex>, MinHeapCmp> heap;

    for (uint32_t i = 0; i < cand_count; ++i) {
      napi_value item = nullptr;
      if (!CheckOk(napi_get_element(env, args[1], i, &item))) continue;
      napi_valuetype vt;
      if (!CheckOk(napi_typeof(env, item, &vt)) || vt != napi_string) continue;
      if (!GetUtf8String(env, item, &b64) || b64.empty()) continue;
      if (!DecodeBase64Into(b64, &decode_buf)) continue;
      if (decode_buf.size() != expected_bytes) continue;

      double sim = DotProductUnalignedF32(query, decode_buf.data(), q_len);
      if (!std::isfinite(sim)) sim = 0.0;
      if (sim > 1.0) sim = 1.0;
      if (sim < -1.0) sim = -1.0;
      if (sim < min_score) continue;

      ScoredIndex entry{static_cast<int32_t>(i), sim};
      if (top_k > 0) {
        if (static_cast<int32_t>(heap.size()) < top_k) {
          heap.push(entry);
        } else if (entry.score > heap.top().score ||
                   (entry.score == heap.top().score && entry.index < heap.top().index)) {
          heap.pop();
          heap.push(entry);
        }
      } else {
        results.push_back(entry);
      }
    }

    if (top_k > 0) {
      results.reserve(heap.size());
      while (!heap.empty()) {
        results.push_back(heap.top());
        heap.pop();
      }
    }

    std::sort(results.begin(), results.end(), [](const ScoredIndex& a, const ScoredIndex& b) {
      if (a.score != b.score) return a.score > b.score;
      return a.index < b.index;
    });
  }

  napi_value out = nullptr;
  napi_create_array_with_length(env, results.size(), &out);
  for (size_t i = 0; i < results.size(); ++i) {
    napi_value obj = nullptr, idx_val = nullptr, score_val = nullptr;
    napi_create_object(env, &obj);
    napi_create_int32(env, results[i].index, &idx_val);
    napi_create_double(env, results[i].score, &score_val);
    napi_set_named_property(env, obj, "index", idx_val);
    napi_set_named_property(env, obj, "score", score_val);
    napi_set_element(env, out, static_cast<uint32_t>(i), obj);
  }
  return out;
}

struct GreedyCluster {
  std::vector<float> centroid;
  std::vector<float> sum;
  std::vector<int32_t> members;
};

// 5. clusterVectorsGreedy(vectorsB64: string[], threshold: number) -> number[][]
napi_value ClusterVectorsGreedy(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 2) {
    napi_throw_type_error(env, nullptr, "clusterVectorsGreedy expects 2 arguments");
    return nullptr;
  }

  bool is_arr = false;
  if (!CheckOk(napi_is_array(env, args[0], &is_arr)) || !is_arr) {
    napi_throw_type_error(env, nullptr, "vectorsB64 must be an array");
    return nullptr;
  }
  double threshold = 0.7;
  napi_get_value_double(env, args[1], &threshold);

  uint32_t count = 0;
  napi_get_array_length(env, args[0], &count);

  std::vector<GreedyCluster> clusters;
  std::vector<uint8_t> decode_buf;
  std::string b64;
  std::vector<float> cur_vec;

  for (uint32_t i = 0; i < count; ++i) {
    napi_value item = nullptr;
    if (!CheckOk(napi_get_element(env, args[0], i, &item))) continue;
    napi_valuetype vt;
    if (!CheckOk(napi_typeof(env, item, &vt)) || vt != napi_string) continue;
    if (!GetUtf8String(env, item, &b64) || b64.empty()) continue;
    if (!DecodeBase64Into(b64, &decode_buf)) continue;
    if (decode_buf.empty() || (decode_buf.size() % 4) != 0) continue;

    size_t dim = decode_buf.size() / 4;
    cur_vec.resize(dim);
    std::memcpy(cur_vec.data(), decode_buf.data(), decode_buf.size());

    int best_idx = -1;
    double best_sim = threshold;
    for (size_t c = 0; c < clusters.size(); ++c) {
      if (clusters[c].centroid.size() != dim) continue;
      double sim = DotProductF32(cur_vec.data(), clusters[c].centroid.data(), dim);
      if (!std::isfinite(sim)) sim = 0.0;
      if (sim > 1.0) sim = 1.0;
      if (sim < -1.0) sim = -1.0;
      if (sim >= best_sim) {
        best_sim = sim;
        best_idx = static_cast<int>(c);
      }
    }

    if (best_idx >= 0) {
      GreedyCluster& cl = clusters[best_idx];
      cl.members.push_back(static_cast<int32_t>(i));
      for (size_t d = 0; d < dim; ++d) {
        cl.sum[d] += cur_vec[d];
      }
      cl.centroid = cl.sum;
      NormalizeInPlace(cl.centroid.data(), dim);
    } else {
      GreedyCluster cl;
      cl.centroid = cur_vec;
      cl.sum = cur_vec;
      cl.members.push_back(static_cast<int32_t>(i));
      clusters.push_back(std::move(cl));
    }
  }

  napi_value out = nullptr;
  napi_create_array_with_length(env, clusters.size(), &out);
  for (size_t c = 0; c < clusters.size(); ++c) {
    const auto& members = clusters[c].members;
    napi_value inner = nullptr;
    napi_create_array_with_length(env, members.size(), &inner);
    for (size_t m = 0; m < members.size(); ++m) {
      napi_value idx_val = nullptr;
      napi_create_int32(env, members[m], &idx_val);
      napi_set_element(env, inner, static_cast<uint32_t>(m), idx_val);
    }
    napi_set_element(env, out, static_cast<uint32_t>(c), inner);
  }
  return out;
}

// 6. detectOptionScreenshotFromRgba(rgba, width, height) -> { optionCount, answer } | null
napi_value DetectOptionScreenshotFromRgba(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  napi_value null_val = nullptr;
  napi_get_null(env, &null_val);
  if (argc < 3) return null_val;

  const uint8_t* data = nullptr;
  size_t len = 0;
  int32_t width = 0, height = 0;
  if (!GetByteSlice(env, args[0], &data, &len)) return null_val;
  if (!CheckOk(napi_get_value_int32(env, args[1], &width)) ||
      !CheckOk(napi_get_value_int32(env, args[2], &height))) {
    return null_val;
  }

  if (width < 85 || width > 520 || height < 45 || height > 240) return null_val;
  size_t total_px = static_cast<size_t>(width) * static_cast<size_t>(height);
  if (len < total_px * 4) return null_val;

  int64_t white_bg = 0;
  int left_limit = std::min(80, static_cast<int>(std::floor(width * 0.45)));
  int radio_limit = std::min(65, static_cast<int>(std::floor(width * 0.42)));
  std::vector<int32_t> row_ink(height, 0);
  std::vector<int32_t> row_green(height, 0);

  for (int y = 0; y < height; ++y) {
    size_t row_off = static_cast<size_t>(y) * static_cast<size_t>(width) * 4;
    for (int x = 0; x < width; ++x) {
      size_t o = row_off + static_cast<size_t>(x) * 4;
      uint8_t r = data[o];
      uint8_t g = data[o + 1];
      uint8_t b = data[o + 2];
      uint8_t a = data[o + 3];
      if (a < 128 || (r > 235 && g > 235 && b > 235)) {
        white_bg += 1;
        continue;
      }
      if (x < left_limit && (r < 210 || g < 210 || b < 210)) {
        row_ink[y] += 1;
      }
      if (x < radio_limit && static_cast<int>(g) > static_cast<int>(r) + 25 &&
          static_cast<int>(g) > static_cast<int>(b) + 15 && g > 100) {
        row_green[y] += 1;
      }
    }
  }

  if (static_cast<double>(white_bg) / static_cast<double>(total_px) < 0.72) {
    return null_val;
  }

  std::vector<std::pair<int, int>> bands;
  bool in_band = false;
  int b_start = 0;
  for (int y = 0; y < height; ++y) {
    if (row_ink[y] >= 2) {
      if (!in_band) {
        in_band = true;
        b_start = y;
      }
    } else if (in_band) {
      int h = y - b_start;
      if (h > 34) return null_val;
      if (h >= 6) bands.emplace_back(b_start, y - 1);
      in_band = false;
    }
  }
  if (in_band) {
    int h = height - b_start;
    if (h > 34) return null_val;
    if (h >= 6) bands.emplace_back(b_start, height - 1);
  }

  if (bands.size() < 2 || bands.size() > 6) return null_val;

  std::string answer;
  int32_t unselected_max = 0;
  for (size_t i = 0; i < bands.size(); ++i) {
    int32_t sum = 0;
    for (int y = bands[i].first; y <= bands[i].second; ++y) {
      sum += row_green[y];
    }
    if (sum >= 35) {
      answer.push_back(static_cast<char>('A' + i));
    } else if (sum > unselected_max) {
      unselected_max = sum;
    }
  }

  if (answer.empty() || unselected_max >= 18) return null_val;

  napi_value obj = nullptr, opt_count_val = nullptr, ans_val = nullptr;
  napi_create_object(env, &obj);
  napi_create_int32(env, static_cast<int32_t>(bands.size()), &opt_count_val);
  napi_create_string_utf8(env, answer.c_str(), answer.size(), &ans_val);
  napi_set_named_property(env, obj, "optionCount", opt_count_val);
  napi_set_named_property(env, obj, "answer", ans_val);
  return obj;
}

// 7. neutralizeOptionScreenshotRgba(rgba, width, height) -> Uint8Array
napi_value NeutralizeOptionScreenshotRgba(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 3) {
    napi_throw_type_error(env, nullptr, "neutralizeOptionScreenshotRgba expects 3 arguments");
    return nullptr;
  }

  const uint8_t* src = nullptr;
  size_t len = 0;
  int32_t width = 0, height = 0;
  if (!GetByteSlice(env, args[0], &src, &len)) {
    napi_throw_type_error(env, nullptr, "rgba must be a Uint8Array or Buffer");
    return nullptr;
  }
  napi_get_value_int32(env, args[1], &width);
  napi_get_value_int32(env, args[2], &height);

  void* out_raw = nullptr;
  napi_value ab = nullptr;
  napi_create_arraybuffer(env, len, &out_raw, &ab);
  uint8_t* out = static_cast<uint8_t*>(out_raw);
  if (len > 0) {
    std::memcpy(out, src, len);
  }

  if (width > 0 && height > 0 && len >= static_cast<size_t>(width) * static_cast<size_t>(height) * 4) {
    int radio_limit = std::min(65, static_cast<int>(std::floor(width * 0.42)));
    for (int y = 0; y < height; ++y) {
      size_t row_off = static_cast<size_t>(y) * static_cast<size_t>(width) * 4;
      for (int x = 0; x < radio_limit; ++x) {
        size_t o = row_off + static_cast<size_t>(x) * 4;
        uint8_t r = out[o];
        uint8_t g = out[o + 1];
        uint8_t b = out[o + 2];
        uint8_t a = out[o + 3];
        if (a < 128) continue;
        if (static_cast<int>(g) > static_cast<int>(r) + 18 &&
            static_cast<int>(g) > static_cast<int>(b) + 12 &&
            g > 85) {
          out[o] = 214;
          out[o + 1] = 218;
          out[o + 2] = 224;
        }
      }
    }
  }

  napi_value ta = nullptr;
  napi_create_typedarray(env, napi_uint8_array, len, ab, 0, &ta);
  return ta;
}

void AppendPngChunk(std::vector<uint8_t>* png, const char type[4], const uint8_t* payload, size_t len) {
  size_t start = png->size();
  png->resize(start + 8 + len + 4);
  uint8_t* dst = png->data() + start;
  WriteU32BE(dst, static_cast<uint32_t>(len));
  std::memcpy(dst + 4, type, 4);
  if (len > 0 && payload != nullptr) {
    std::memcpy(dst + 8, payload, len);
  }
  uLong crc = crc32(0L, Z_NULL, 0);
  crc = crc32(crc, dst + 4, static_cast<uInt>(4 + len));
  WriteU32BE(dst + 8 + len, static_cast<uint32_t>(crc));
}

// 8. encodeRgbaToPng(rgba, width, height) -> Buffer
napi_value EncodeRgbaToPng(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 3) {
    napi_throw_type_error(env, nullptr, "encodeRgbaToPng expects 3 arguments");
    return nullptr;
  }

  const uint8_t* rgba = nullptr;
  size_t len = 0;
  int32_t width = 0, height = 0;
  if (!GetByteSlice(env, args[0], &rgba, &len)) {
    napi_throw_type_error(env, nullptr, "rgba must be a Uint8Array or Buffer");
    return nullptr;
  }
  napi_get_value_int32(env, args[1], &width);
  napi_get_value_int32(env, args[2], &height);
  if (width <= 0 || height <= 0 || len < static_cast<size_t>(width) * static_cast<size_t>(height) * 4) {
    napi_throw_range_error(env, nullptr, "Invalid RGBA dimensions or buffer length");
    return nullptr;
  }

  const size_t row_bytes = static_cast<size_t>(width) * 4;
  const size_t raw_size = (row_bytes + 1) * static_cast<size_t>(height);
  std::vector<uint8_t> raw(raw_size);
  for (int y = 0; y < height; ++y) {
    size_t dst_off = static_cast<size_t>(y) * (row_bytes + 1);
    raw[dst_off] = 0; // filter byte: None
    std::memcpy(raw.data() + dst_off + 1, rgba + static_cast<size_t>(y) * row_bytes, row_bytes);
  }

  uLongf comp_bound = compressBound(static_cast<uLong>(raw_size));
  std::vector<uint8_t> idat(comp_bound);
  uLongf comp_len = comp_bound;
  int zrc = compress2(idat.data(), &comp_len, raw.data(), static_cast<uLong>(raw_size), Z_BEST_SPEED);
  if (zrc != Z_OK) {
    napi_throw_error(env, nullptr, "zlib compress2 failed");
    return nullptr;
  }

  static const uint8_t kPngSig[8] = {137, 80, 78, 71, 13, 10, 26, 10};
  uint8_t ihdr[13];
  WriteU32BE(ihdr, static_cast<uint32_t>(width));
  WriteU32BE(ihdr + 4, static_cast<uint32_t>(height));
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  std::vector<uint8_t> png;
  png.reserve(8 + 25 + 12 + comp_len + 12);
  png.insert(png.end(), kPngSig, kPngSig + 8);
  AppendPngChunk(&png, "IHDR", ihdr, sizeof(ihdr));
  AppendPngChunk(&png, "IDAT", idat.data(), static_cast<size_t>(comp_len));
  AppendPngChunk(&png, "IEND", nullptr, 0);

  napi_value out = nullptr;
  void* dummy = nullptr;
  napi_create_buffer_copy(env, png.size(), png.data(), &dummy, &out);
  return out;
}

std::vector<std::string> NormalizeZojLines(const std::string& raw) {
  std::vector<std::string> lines;
  std::string cur;
  cur.reserve(raw.size() < 256 ? raw.size() : 256);
  for (size_t i = 0; i < raw.size(); ++i) {
    char c = raw[i];
    if (c == '\r') {
      if (i + 1 < raw.size() && raw[i + 1] == '\n') ++i;
      while (!cur.empty() && (cur.back() == ' ' || cur.back() == '\t')) cur.pop_back();
      lines.push_back(std::move(cur));
      cur.clear();
    } else if (c == '\n') {
      while (!cur.empty() && (cur.back() == ' ' || cur.back() == '\t')) cur.pop_back();
      lines.push_back(std::move(cur));
      cur.clear();
    } else {
      cur.push_back(c);
    }
  }
  while (!cur.empty() && (cur.back() == ' ' || cur.back() == '\t')) cur.pop_back();
  lines.push_back(std::move(cur));
  while (!lines.empty() && lines.back().empty()) {
    lines.pop_back();
  }
  return lines;
}

std::string JoinLines(const std::vector<std::string>& lines) {
  std::string out;
  for (size_t i = 0; i < lines.size(); ++i) {
    if (i > 0) out.push_back('\n');
    out += lines[i];
  }
  return out;
}

std::string StripWhitespaceUtf8(const std::string& s) {
  std::string out;
  out.reserve(s.size());
  for (size_t i = 0; i < s.size(); ++i) {
    unsigned char c = static_cast<unsigned char>(s[i]);
    if (c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v') continue;
    // UTF-8 NBSP (C2 A0)
    if (c == 0xC2 && i + 1 < s.size() && static_cast<unsigned char>(s[i + 1]) == 0xA0) {
      ++i;
      continue;
    }
    // UTF-8 ideographic space (E3 80 80)
    if (c == 0xE3 && i + 2 < s.size() && static_cast<unsigned char>(s[i + 1]) == 0x80 &&
        static_cast<unsigned char>(s[i + 2]) == 0x80) {
      i += 2;
      continue;
    }
    out.push_back(static_cast<char>(c));
  }
  return out;
}

std::string SliceUtf16Units(const std::string& s, size_t max_units) {
  size_t units = 0;
  size_t i = 0;
  while (i < s.size() && units < max_units) {
    unsigned char c = static_cast<unsigned char>(s[i]);
    size_t seq_len = 1;
    size_t code_units = 1;
    if ((c & 0x80) == 0) {
      seq_len = 1;
    } else if ((c & 0xE0) == 0xC0) {
      seq_len = 2;
    } else if ((c & 0xF0) == 0xE0) {
      seq_len = 3;
    } else if ((c & 0xF8) == 0xF0) {
      seq_len = 4;
      code_units = 2;
    }
    if (i + seq_len > s.size()) break;
    if (units + code_units > max_units) break;
    i += seq_len;
    units += code_units;
  }
  return s.substr(0, i);
}

// 9. compareZoj(stdOut: string, userOut: string) -> { status, resultCode, detail }
napi_value CompareZoj(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  std::string std_raw, usr_raw;
  if (argc >= 1) {
    napi_valuetype vt;
    if (CheckOk(napi_typeof(env, args[0], &vt)) && vt == napi_string) {
      GetUtf8String(env, args[0], &std_raw);
    }
  }
  if (argc >= 2) {
    napi_valuetype vt;
    if (CheckOk(napi_typeof(env, args[1], &vt)) && vt == napi_string) {
      GetUtf8String(env, args[1], &usr_raw);
    }
  }

  auto std_lines = NormalizeZojLines(std_raw);
  auto usr_lines = NormalizeZojLines(usr_raw);
  std::string std_norm = JoinLines(std_lines);
  std::string usr_norm = JoinLines(usr_lines);

  const char* status_str = "WA";
  int32_t result_code = 6;
  std::string detail;

  if (std_norm == usr_norm) {
    status_str = "AC";
    result_code = 4;
    detail = "输出与标准答案完全一致 (OJ_AC)";
  } else {
    std::string std_compact = StripWhitespaceUtf8(std_norm);
    std::string usr_compact = StripWhitespaceUtf8(usr_norm);
    if (!std_compact.empty() && std_compact == usr_compact) {
      status_str = "PE";
      result_code = 5;
      detail = "格式错误 (OJ_PE)：非空白输出正确，但空格或换行符格式与标准输出不一致";
    } else {
      size_t max_len = std::max(std_lines.size(), usr_lines.size());
      size_t diff_line = 1;
      std::string expected_preview;
      std::string actual_preview;
      for (size_t i = 0; i < max_len; ++i) {
        const std::string& sl = i < std_lines.size() ? std_lines[i] : "";
        const std::string& ul = i < usr_lines.size() ? usr_lines[i] : "";
        if (sl != ul) {
          diff_line = i + 1;
          expected_preview = i < std_lines.size() ? SliceUtf16Units(sl, 60) : "<EOF>";
          actual_preview = i < usr_lines.size() ? SliceUtf16Units(ul, 60) : "<EOF>";
          break;
        }
      }
      status_str = "WA";
      result_code = 6;
      detail = "第 " + std::to_string(diff_line) + " 行输出不符 (OJ_WA)：期望 \"" +
               expected_preview + "\"，实际 \"" + actual_preview + "\"";
    }
  }

  napi_value obj = nullptr, st_val = nullptr, code_val = nullptr, det_val = nullptr;
  napi_create_object(env, &obj);
  napi_create_string_utf8(env, status_str, NAPI_AUTO_LENGTH, &st_val);
  napi_create_int32(env, result_code, &code_val);
  napi_create_string_utf8(env, detail.c_str(), detail.size(), &det_val);
  napi_set_named_property(env, obj, "status", st_val);
  napi_set_named_property(env, obj, "resultCode", code_val);
  napi_set_named_property(env, obj, "detail", det_val);
  return obj;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor descs[] = {
      {"version", nullptr, Version, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"normalizeVectorL2", nullptr, NormalizeVectorL2, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"cosineSimilarityNormalized", nullptr, CosineSimilarityNormalized, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"batchCosineTopK", nullptr, BatchCosineTopK, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"clusterVectorsGreedy", nullptr, ClusterVectorsGreedy, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"detectOptionScreenshotFromRgba", nullptr, DetectOptionScreenshotFromRgba, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"neutralizeOptionScreenshotRgba", nullptr, NeutralizeOptionScreenshotRgba, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"encodeRgbaToPng", nullptr, EncodeRgbaToPng, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"compareZoj", nullptr, CompareZoj, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(descs) / sizeof(descs[0]), descs);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
