require("dotenv").config();
const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { createClient } = require("@supabase/supabase-js");

const app = express();
const multer = require("multer");
const upload = multer({ storage: multer.memoryStorage() }); 
app.use(cors({ origin: "*"}));
app.use(express.json());

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY || !process.env.JWT_SECRET) {
  console.error("❌ Missing ENV variables");
  process.exit(1);
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
);

const JWT_SECRET = process.env.JWT_SECRET;

const SUPABASE_IMAGE_BASE = "https://jxucfgophluykubxvphe.supabase.co/storage/v1/object/public/products/";
const BUCKET = "products";

/* ======================= HELPERS ======================= */
const mapProductImage = (product) => {
  if (!product) return product;
  return {
    ...product,
    image: product.image ? SUPABASE_IMAGE_BASE + product.image : null,
  };
};

const mapProductsImage = (products = []) =>
  products.map(mapProductImage);

const mapShopLogo = (shop) => {
  if (!shop) return shop;
  return {
    ...shop,
    logo: shop.logo ? SUPABASE_IMAGE_BASE + shop.logo : null,
  };
};

/* ======================= AUTH ======================= */
const authMiddleware = (roles = []) => (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ message: "Unauthorized" });

    const token = authHeader.split(" ")[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;

    if (roles.length && !roles.includes(decoded.role)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    next();
  } catch {
    res.status(401).json({ message: "Invalid token" });
  }
};

/* ======================= AUTH ROUTES ======================= */
app.post("/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password)
      return res.status(400).json({ message: "Missing email or password" });

    const { data: user, error } = await supabase
      .from("users")
      .select("*")
      .eq("email", email)
      .single();

    if (error || !user)
      return res.status(400).json({ message: "User not found" });

    if (!user.is_active)
      return res.status(403).json({ message: "Account locked" });

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch)
      return res.status(400).json({ message: "Wrong password" });

    const token = jwt.sign(
      { id: user.id, role: user.role },
      JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    });
  } catch (err) {
    console.error("LOGIN ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});
// POST /auth/forgot-password - Lưu yêu cầu vào DB
app.post("/auth/forgot-password", async (req, res) => {
  try {
    const { email, fullName, phone } = req.body;

    if (!email || !fullName || !phone) {
      return res.status(400).json({ message: "Vui lòng cung cấp đầy đủ thông tin" });
    }

    // Tìm user
    const { data: user } = await supabase
      .from("users")
      .select("id, email, name, phone")
      .eq("email", email.trim().toLowerCase())
      .single();

    // Lưu yêu cầu dù có tìm thấy user hay không (tránh lộ thông tin)
    const { data: request, error } = await supabase
      .from("password_reset_requests")
      .insert({
        user_id: user?.id || null,
        email: email.trim().toLowerCase(),
        full_name: fullName.trim(),
        phone: phone.trim(),
        status: "pending",
      })
      .select()
      .single();

    if (error) throw error;

    console.log("Yêu cầu quên mật khẩu mới - ID:", request.id);
    console.log(`Email: ${email} | Tên: ${fullName} | SĐT: ${phone}`);

    res.json({
      message: "Yêu cầu đã được gửi thành công! Admin sẽ xử lý và liên hệ bạn sớm.",
    });
  } catch (err) {
    console.error("FORGOT PASSWORD ERROR:", err);
    res.status(500).json({ message: "Lỗi server" });
  }
});
// GET /admin/password-requests - Chỉ admin mới được xem
app.get("/admin/password-requests", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("password_reset_requests")
      .select(`
        id,
        email,
        full_name,
        phone,
        status,
        requested_at,
        users!user_id (name, phone)
      `)
      .order("requested_at", { ascending: false });

    if (error) throw error;

    res.json(data);
  } catch (err) {
    console.error("GET PASSWORD REQUESTS ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// POST /admin/password-requests/:id/process - Cấp mật khẩu cố định 123456
app.post("/admin/password-requests/:id/process", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { id } = req.params;

    const fixedPassword = "123456"; // Mật khẩu cố định dễ nhớ
    const hash = await bcrypt.hash(fixedPassword, 10);

    const { data: request, error: reqError } = await supabase
      .from("password_reset_requests")
      .select("user_id, email")
      .eq("id", id)
      .single();

    if (reqError || !request.user_id) {
      return res.status(400).json({ message: "Không tìm thấy tài khoản hợp lệ để reset" });
    }

    // Cập nhật mật khẩu user
    const { error: updateError } = await supabase
      .from("users")
      .update({ password: hash })
      .eq("id", request.user_id);

    if (updateError) throw updateError;

    // Cập nhật trạng thái yêu cầu
    const { error: statusError } = await supabase
      .from("password_reset_requests")
      .update({
        status: "processed",
        processed_at: new Date(),
        processed_by: req.user.id,
        new_password_plain: fixedPassword, // lưu tạm để admin thấy
      })
      .eq("id", id);

    if (statusError) throw statusError;

    res.json({ 
      message: "Đã cấp mật khẩu mới thành công",
      newPassword: fixedPassword,
      email: request.email // để admin biết gửi cho ai
    });
  } catch (err) {
    console.error("PROCESS PASSWORD REQUEST ERROR:", err);
    res.status(500).json({ message: "Lỗi xử lý yêu cầu" });
  }
});

// DELETE /admin/password-requests/:id - Xóa yêu cầu
app.delete("/admin/password-requests/:id", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { id } = req.params;

    const { error } = await supabase
      .from("password_reset_requests")
      .delete()
      .eq("id", id);

    if (error) throw error;

    res.json({ message: "Đã xóa yêu cầu thành công" });
  } catch (err) {
    console.error("DELETE PASSWORD REQUEST ERROR:", err);
    res.status(500).json({ message: "Lỗi xóa yêu cầu" });
  }
});
app.post("/auth/register", async (req, res) => {
  console.log("🚀 /auth/register HIT!");
  console.log("Body nhận được:", req.body);

  try {
    const { email, password, name, is_seller = false, shop_name } = req.body;

    if (!email || !password || !name) {
      return res.status(400).json({ message: "Thiếu email, password hoặc name" });
    }

    // Kiểm tra email tồn tại
    const { data: existedUser } = await supabase
      .from("users")
      .select("id")
      .eq("email", email)
      .single();

    if (existedUser) {
      return res.status(400).json({ message: "Email đã tồn tại" });
    }

    const hash = await bcrypt.hash(password, 10);
    const role = is_seller ? "seller" : "customer";

    console.log("Chuẩn bị insert user với role:", role);

    // INSERT USER - QUAN TRỌNG: phải ghi rõ role để override default
    const { data: user, error: userError } = await supabase
      .from("users")
      .insert({
        email: email.trim().toLowerCase(),
        password: hash,
        name: name.trim(),
        role: role,  // <-- GHI RÕ ROLE, KHÔNG DỰA VÀO DEFAULT
        is_active: true,
      })
      .select("id, email, name, role")
      .single();

    if (userError) {
      console.error("❌ LỖI INSERT USER:", userError);
      return res.status(400).json({ 
        message: "Tạo tài khoản thất bại", 
        details: userError.message 
      });
    }

    console.log("✅ User tạo thành công:", user);

    // TẠO SHOP NẾU LÀ SELLER
    if (is_seller) {
      if (!shop_name || !shop_name.trim()) {
        return res.status(400).json({ message: "Tên cửa hàng là bắt buộc" });
      }

      console.log("Đang tạo shop cho user:", user.id, "tên:", shop_name.trim());

      const { data: shop, error: shopError } = await supabase
        .from("shops")
        .insert({
          owner_id: user.id,
          name: shop_name.trim(),
          description: "Cửa hàng mới được tạo tự động khi đăng ký",
          logo: null,
          balance: 0,
        })
        .select("id, name, owner_id")
        .single();

      if (shopError) {
        console.error("❌ LỖI TẠO SHOP:", shopError);
        // Không rollback user để người dùng vẫn đăng nhập được
        return res.status(500).json({ 
          message: "Tạo cửa hàng thất bại (tài khoản vẫn được tạo)", 
          details: shopError.message 
        });
      }

      console.log("✅ Shop tạo thành công:", shop);
    }

    // TRẢ VỀ THÀNH CÔNG
    res.json({
      message: "Đăng ký thành công!",
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    });

  } catch (err) {
    console.error("💥 REGISTER CRASH:", err);
    res.status(500).json({ message: "Lỗi server không xác định" });
  }
});
/* ======================= UPDATE PROFILE ======================= */
app.get("/user/profile", authMiddleware(), async (req, res) => {
  try {
    const { data: user, error } = await supabase
      .from("users")
      .select("id, email, name, phone, avatar, role")
      .eq("id", req.user.id)
      .single();

    if (error || !user) {
      return res.status(404).json({ message: "User not found" });
    }

    res.json(user);
  } catch (err) {
    console.error("GET PROFILE ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});
app.put("/user/profile", authMiddleware(), async (req, res) => {
  try {
    const { name, phone, avatar } = req.body;

    if (!name) {
      return res.status(400).json({ message: "Name is required" });
    }

    const { data, error } = await supabase
      .from("users")
      .update({
        name,
        phone,
        avatar,
      })
      .eq("id", req.user.id)
      .select("id,email,name,avatar,phone,role")
      .single();

    if (error) {
      console.error("UPDATE PROFILE ERROR:", error);
      return res.status(400).json({ message: error.message });
    }

    res.json(data);
  } catch (err) {
    console.error("UPDATE PROFILE ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

/* ======================= HOME ======================= */
app.get("/home", async (req, res) => {
  try {
    const { data: parents } = await supabase
      .from("categories")
      .select("*")
      .is("parent_id", null);

    const { data: children } = await supabase
      .from("categories")
      .select("*")
      .not("parent_id", "is", null);

    const categories = parents.map(p => ({
      ...p,
      children: children.filter(c => c.parent_id === p.id)
    }));

    const { data: products } = await supabase
      .from("products")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(10);

    const { data: featured } = await supabase
      .from("products")
      .select("*")
      .order("rating", { ascending: false })
      .limit(10);

    res.json({
      categories,
      products: mapProductsImage(products),
      featured: mapProductsImage(featured),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Home error" });
  }
});
/* ======================= PRODUCTS ======================= */
app.get("/products", async (req, res) => {
  try {
    const { category_id, search, sort } = req.query;

    let query = supabase
      .from("products")
      .select("*");

    if (category_id) query = query.eq("category_id", category_id);

    if (search) query = query.ilike("name", `%${search}%`);

    if (sort === "price_asc")
      query = query.order("price", { ascending: true });
    if (sort === "price_desc")
      query = query.order("price", { ascending: false });
    if (sort === "rating")
      query = query.order("rating", { ascending: false });

    const { data, error } = await query;
    if (error) return res.status(400).json({ message: error.message });

    res.json(mapProductsImage(data));
  } catch (err) {
    res.status(500).json({ message: "Products error" });
  }
});
app.get("/products/:id", async (req, res) => {
  try {
    const { id } = req.params;

    const { data, error } = await supabase
      .from("products")
      .select(`
        id,
        name,
        price,
        image,
        rating,
        rating_count,
        description,
        product_variants (
          id,
          size,
          color,
          price,
          stock
        ),
        shops ( 
          id,
          name,
          logo
        )
      `)
      .eq("id", id)
      .single();

    if (error || !data) {
      return res.status(404).json({ message: "Product not found" });
    }

    // Map ảnh sản phẩm
    const mappedProduct = mapProductImage(data);

    // Thêm thông tin shop với full URL logo nếu có
    const shopInfo = data.shops ? {
      id: data.shops.id,
      name: data.shops.name,
      logo: data.shops.logo ? SUPABASE_IMAGE_BASE + data.shops.logo : null,
    } : null;

    res.json({
      ...mappedProduct,
      shop: shopInfo,
    });
  } catch (err) {
    console.error("Product detail error:", err);
    res.status(500).json({ message: "Product detail error" });
  }
});
/* ======================= ADDRESSES ======================= */
app.get("/addresses", authMiddleware(), async (req, res) => {
  const { data, error } = await supabase
    .from("addresses")
    .select("*")
    .eq("user_id", req.user.id);

  if (error) return res.status(400).json({ message: error.message });
  res.json(data);
});

app.post("/addresses", authMiddleware(), async (req, res) => {
  const { full_name, phone, address, is_default } = req.body;
  if (!full_name || !phone || !address)
    return res.status(400).json({ message: "Missing fields" });

  const { data, error } = await supabase
    .from("addresses")
    .insert({
      user_id: req.user.id,
      full_name,
      phone,
      address,
      is_default: !!is_default,
    })
    .select()
    .single();

  if (error) return res.status(400).json({ message: error.message });
  res.json(data);
});
app.get("/cart", authMiddleware(), async (req, res) => {
  const { data, error } = await supabase
    .from("cart")
    .select(`
      id,
      quantity,
      product_variants (
        id,
        price,
        size,
        color,
        products (
          id,
          name,
          image
        )
      )
    `)
    .eq("user_id", req.user.id);

  if (error) return res.status(400).json({ message: error.message });

  const result = data.map(item => ({
    ...item,
    product_variants: {
      ...item.product_variants,
      products: mapProductImage(item.product_variants.products)
    }
  }));

  res.json(result);
});

app.post("/cart", authMiddleware(), async (req, res) => {
  const { variant_id, quantity } = req.body;

  if (!variant_id || !quantity) {
    return res.status(400).json({ message: "Missing fields" });
  }

  // nếu đã có thì update
  const { data: existed } = await supabase
    .from("cart")
    .select("id, quantity")
    .eq("user_id", req.user.id)
    .eq("variant_id", variant_id)
    .single();

  if (existed) {
    await supabase
      .from("cart")
      .update({ quantity: existed.quantity + quantity })
      .eq("id", existed.id);

    return res.json({ message: "Cart updated" });
  }

  await supabase.from("cart").insert({
    user_id: req.user.id,
    variant_id,
    quantity,
  });

  res.json({ message: "Added to cart" });
});
app.put("/cart/:id", authMiddleware(), async (req, res) => {
  const { quantity } = req.body;

  if (!quantity || quantity <= 0) {
    return res.status(400).json({ message: "Invalid quantity" });
  }

  await supabase
    .from("cart")
    .update({ quantity })
    .eq("id", req.params.id)
    .eq("user_id", req.user.id);

  res.json({ message: "Cart updated" });
});
app.delete("/cart/:id", authMiddleware(), async (req, res) => {
  await supabase
    .from("cart")
    .delete()
    .eq("id", req.params.id)
    .eq("user_id", req.user.id);

  res.json({ message: "Removed from cart" });
});
app.get("/favorites/:productId", authMiddleware(), async (req, res) => {
  const { productId } = req.params;

  const { data } = await supabase
    .from("favorites")
    .select("product_id")
    .eq("user_id", req.user.id)
    .eq("product_id", productId)
    .single();

  res.json({ isFavorite: !!data });
});
app.post("/favorites/toggle", authMiddleware(), async (req, res) => {
  const { product_id } = req.body;

  if (!product_id) {
    return res.status(400).json({ message: "Missing product_id" });
  }

  // check tồn tại
  const { data: existed } = await supabase
    .from("favorites")
    .select("*")
    .eq("user_id", req.user.id)
    .eq("product_id", product_id)
    .single();

  // nếu đã có → xoá
  if (existed) {
    await supabase
      .from("favorites")
      .delete()
      .eq("user_id", req.user.id)
      .eq("product_id", product_id);

    return res.json({ favorite: false });
  }

  // chưa có → thêm
  await supabase.from("favorites").insert({
    user_id: req.user.id,
    product_id,
  });

  res.json({ favorite: true });
});
app.get("/favorites", authMiddleware(), async (req, res) => {
  const { data, error } = await supabase
    .from("favorites")
    .select(`
      product_id,
      products (
        id,
        name,
        image,
        price,
        rating
      )
    `)
    .eq("user_id", req.user.id);

  if (error) return res.status(400).json({ message: error.message });

  res.json(
    data.map(f => mapProductImage(f.products))
  );
});

/* ======================= CHECKOUT ======================= */
app.post("/checkout", authMiddleware(), async (req, res) => {
  try {
    const { address_id, payment_method = "cod" } = req.body;

    if (!address_id) {
      return res.status(400).json({ message: "Missing address" });
    }

    // 1️⃣ Lấy cart
    const { data: cartItems } = await supabase
      .from("cart")
      .select(`
        id,
        quantity,
        product_variants (
          id,
          price
        )
      `)
      .eq("user_id", req.user.id);

    if (!cartItems || cartItems.length === 0) {
      return res.status(400).json({ message: "Cart is empty" });
    }

    // 2️⃣ Tính tổng tiền
    const total_price = cartItems.reduce(
      (sum, item) => sum + item.product_variants.price * item.quantity,
      0
    );

    // 3️⃣ Tạo ORDER
    const { data: order, error: orderErr } = await supabase
      .from("orders")
      .insert({
        user_id: req.user.id,
        address_id,
        total_price,
        status: "pending",
      })
      .select()
      .single();

    if (orderErr) throw orderErr;

    // 4️⃣ Tạo ORDER ITEMS
    const orderItems = cartItems.map(item => ({
      order_id: order.id,
      variant_id: item.product_variants.id,
      price: item.product_variants.price,
      quantity: item.quantity,
    }));

    await supabase.from("order_items").insert(orderItems);

    // 5️⃣ Tạo PAYMENT
    await supabase.from("payments").insert({
      order_id: order.id,
      method: payment_method,
      status: "pending",
    });

    // 6️⃣ Xoá CART
    await supabase
      .from("cart")
      .delete()
      .eq("user_id", req.user.id);

    res.json({
      message: "Order created",
      order_id: order.id,
    });
  } catch (err) {
    console.error("CHECKOUT ERROR:", err);
    res.status(500).json({ message: "Checkout failed" });
  }
});
app.get("/orders/:id", authMiddleware(), async (req, res) => {
  const orderId = req.params.id;
  const userId = req.user.id;

  const { data: order } = await supabase
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .eq("user_id", userId)
    .single();

  const { data: items } = await supabase
    .from("order_items")
    .select(`
      id,
      variant_id,
      price,
      quantity,
      product_variants (
        size,
        color,
        product_id,
        products (name)
      )
    `)
    .eq("order_id", orderId);

  // Check reviewed
  const itemsWithReview = await Promise.all(
  items.map(async (i) => {
    const productId = i.product_variants.product_id;

    const { data: review } = await supabase
      .from("reviews")
      .select("id")
      .eq("user_id", userId)
      .eq("product_id", productId)
      .eq("order_id", orderId)
      .single();

    return {
      id: i.id,
      product_id: productId, // ⭐⭐ QUAN TRỌNG ⭐⭐
      price: i.price,
      quantity: i.quantity,
      size: i.product_variants.size,
      color: i.product_variants.color,
      product_name: i.product_variants.products.name,
      reviewed: !!review,
    };
  })
);


  res.json({ order, items: itemsWithReview });
});
/* ======================= LIST ORDERS BY PRODUCT ======================= */
/* ======================= DANH SÁCH ĐƠN HÀNG CỦA CUSTOMER ======================= */
app.get("/orders", authMiddleware(), async (req, res) => {
  try {
    const userId = req.user.id;

    // Chỉ customer mới được xem đơn của mình
    if (req.user.role !== "customer") {
      return res.status(403).json({ message: "Chỉ khách hàng mới xem được đơn hàng" });
    }

    const { data: orders, error } = await supabase
      .from("orders")
      .select(`
        id,
        created_at,
        status,
        total_price,
        address_id,
        addresses (
          full_name,
          phone,
          address
        )
      `)
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (error) throw error;

    res.json(orders || []);
  } catch (err) {
    console.error("GET CUSTOMER ORDERS ERROR:", err);
    res.status(500).json({ message: "Không thể tải đơn hàng" });
  }
});

// Lấy danh sách đánh giá của 1 sản phẩm
app.get("/reviews/:productId", async (req, res) => {
  const { productId } = req.params;
  try {
    const { data, error } = await supabase
      .from("reviews")
      .select(`
        id,
        rating,
        comment,
        user_id,
        users (name, avatar)
      `)
      .eq("product_id", productId)
      .order("created_at", { ascending: false });

    if (error) throw error;

    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Cannot get reviews" });
  }
});
/* ======================= REVIEWS ======================= */
app.post("/reviews", authMiddleware(), async (req, res) => {
  try {
    const { product_id, order_id, rating, comment } = req.body;

    if (!product_id || !order_id || !rating || !comment) {
      return res.status(400).json({ message: "Missing fields" });
    }

    const { data, error } = await supabase
      .from("reviews")
      .insert({
        user_id: req.user.id,
        product_id,
        order_id,
        rating,
        comment,
      })
      .select()
      .single();

    if (error) return res.status(400).json({ message: error.message });

    res.json({ message: "Review submitted", review: data });
  } catch (err) {
    console.error("REVIEW ERROR:", err);
    res.status(500).json({ message: "Cannot submit review" });
  }
});

/* ======================= COMPLETE ORDER (CUSTOMER) ======================= */
/* ======================= CUSTOMER XÁC NHẬN HOÀN THÀNH ĐƠN HÀNG - TÍNH PHÍ 5% CHO SÀN ======================= */
app.post("/orders/:id/complete", authMiddleware(), async (req, res) => {
  try {
    const orderId = req.params.id;

    // 1. Lấy thông tin đơn hàng và kiểm tra quyền
    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select("id, status, total_price, user_id")
      .eq("id", orderId)
      .eq("user_id", req.user.id)
      .single();

    if (orderError || !order) {
      return res.status(404).json({ message: "Đơn hàng không tồn tại" });
    }

    if (order.status !== "shipped") {
      return res.status(400).json({ message: "Chỉ hoàn thành được đơn đang giao" });
    }

    // 2. Lấy tất cả sản phẩm trong đơn để xác định shop
    const { data: orderItems, error: itemsError } = await supabase
      .from("order_items")
      .select(`
        quantity,
        price,
        product_variants (
          products (
            shop_id
          )
        )
      `)
      .eq("order_id", orderId);

    if (itemsError || !orderItems || orderItems.length === 0) {
      return res.status(400).json({ message: "Đơn hàng không có sản phẩm" });
    }

    // Giả sử tất cả sản phẩm trong đơn thuộc 1 shop (hợp lý với app hiện tại)
    const shopId = orderItems[0].product_variants.products.shop_id;

    // Kiểm tra tất cả sản phẩm có cùng shop_id không (tránh lỗi nếu đơn đa shop)
    const allSameShop = orderItems.every(
      item => item.product_variants.products.shop_id === shopId
    );

    if (!allSameShop) {
      return res.status(400).json({ message: "Đơn hàng có sản phẩm từ nhiều shop - chưa hỗ trợ" });
    }

    // 3. Tính phí sàn 5% và doanh thu shop 95%
    const platformFee = order.total_price * 0.05; // 5%
    const shopRevenue = order.total_price * 0.95; // 95%

    // 4. Cộng tiền vào balance của shop
    const { error: balanceError } = await supabase
      .rpc("increment_shop_balance", { 
        shop_id_param: shopId, 
        amount: shopRevenue 
      });

    if (balanceError) {
      // Nếu chưa có function, dùng update trực tiếp
      const { data: shop, error: getShopError } = await supabase
        .from("shops")
        .select("balance")
        .eq("id", shopId)
        .single();

      if (getShopError) throw getShopError;

      const { error: updateError } = await supabase
        .from("shops")
        .update({ balance: shop.balance + shopRevenue })
        .eq("id", shopId);

      if (updateError) throw updateError;
    }

    // 5. Cập nhật trạng thái đơn thành completed
    const { error: statusError } = await supabase
      .from("orders")
      .update({ status: "completed" })
      .eq("id", orderId);

    if (statusError) throw statusError;

    res.json({ 
      message: "Đơn hàng hoàn thành! Doanh thu đã được chuyển cho shop",
      shop_revenue: shopRevenue,
      platform_fee: platformFee
    });
  } catch (err) {
    console.error("COMPLETE ORDER ERROR:", err);
    res.status(500).json({ message: "Lỗi server khi hoàn thành đơn" });
  }
});
// PUT /orders/:id/status - Cho customer hủy đơn
app.put("/orders/:id/status", authMiddleware(), async (req, res) => {
  try {
    const { status } = req.body;
    if (status !== "cancelled") {
      return res.status(400).json({ message: "Chỉ được hủy đơn" });
    }

    const { data: order } = await supabase
      .from("orders")
      .select("status, user_id")
      .eq("id", req.params.id)
      .single();

    if (order.user_id !== req.user.id) {
      return res.status(403).json({ message: "Không phải đơn hàng của bạn" });
    }

    if (!["pending", "paid"].includes(order.status)) {
      return res.status(400).json({ message: "Chỉ hủy được đơn đang chờ xử lý hoặc đã thanh toán" });
    }

    await supabase.from("orders").update({ status: "cancelled" }).eq("id", req.params.id);

    res.json({ message: "Đơn hàng đã được hủy" });
  } catch (err) {
    res.status(500).json({ message: "Lỗi server" });
  }
});
/* ======================= UPLOAD IMAGE ======================= */
/* ======================= UPLOAD IMAGE (SỬA CHO REACT NATIVE WEB) ======================= */
// Tạo folder products nếu chưa có (chạy 1 lần)
app.post("/init-storage", async (req, res) => {
  const { data, error } = await supabase.storage.from(BUCKET).createBucket();
  if (error && error.message !== 'Bucket already exists') console.error(error);
  res.json({ message: "Storage ready" });
});

app.post("/upload", authMiddleware(), upload.single("file"), async (req, res) => {
  try {
    console.log("=== UPLOAD HIT ===");
    if (!req.file) {
      return res.status(400).json({ message: "No file received by server" });
    }

    // ❌ XÓA PREFIX "products/" - LƯU THẲNG ROOT BUCKET
    const path = `${Date.now()}_${req.file.originalname.replace(/[^a-zA-Z0-9.]/g, "_")}`;

    const { error } = await supabase.storage
      .from(BUCKET)  // "products"
      .upload(path, req.file.buffer, {
        contentType: req.file.mimetype,
        upsert: true,
      });

    if (error) {
      console.error("Supabase error:", error);
      return res.status(500).json({ message: "Upload failed", details: error.message });
    }

    console.log("✅ Success! Path:", path); // "1766...jpg" (KHÔNG có folder)
    res.json({ path });
  } catch (err) {
    console.error("CRASH IN UPLOAD ROUTE:", err);
    res.status(500).json({ message: "Server crash" });
  }
});
app.post(
  '/user/upload-avatar',
  authMiddleware(),
  upload.single('avatar'),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: 'Không có file được gửi lên' });
      }

      const userId = req.user.id;
      const fileExt = req.file.mimetype.split('/')[1] || 'jpg';
      const fileName = `avatar_${userId}_${Date.now()}.${fileExt}`;

      const { data, error } = await supabaseAdmin.storage
        .from('avatars')
        .upload(fileName, req.file.buffer, {
          contentType: req.file.mimetype,
          upsert: true,
        });

      if (error) {
        console.error('Supabase upload error:', error);
        return res.status(500).json({
          message: 'Upload lên Supabase thất bại',
          details: error.message,
        });
      }

      // Lấy public URL
      const { data: urlData } = supabaseAdmin.storage
        .from('avatars')
        .getPublicUrl(fileName);

      res.json({
        success: true,
        avatarUrl: urlData.publicUrl,
      });
    } catch (err) {
      console.error('Upload avatar route error:', err);
      res.status(500).json({ message: 'Lỗi server khi upload avatar' });
    }
  }
);
/* ======================= SELLER REGISTER (CREATE SHOP) ======================= */
app.post("/seller/register", authMiddleware(), async (req, res) => {
  try {
    if (req.user.role === "seller") {
      return res.status(400).json({ message: "Already a seller" });
    }

    const { name, description, logo } = req.body;
    if (!name) return res.status(400).json({ message: "Shop name required" });

    const { data: shop, error } = await supabase
      .from("shops")
      .insert({
        owner_id: req.user.id,
        name,
        description,
        logo,
      })
      .select()
      .single();

    if (error) throw error;

    // Update user role
    await supabase.from("users").update({ role: "seller" }).eq("id", req.user.id);

    res.json(mapShopLogo(shop));
  } catch (err) {
    console.error("SELLER REGISTER ERROR:", err);
    res.status(500).json({ message: "Cannot register shop" });
  }
});

/* ======================= GET SHOP INFO ======================= */
app.get("/seller/shop", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("shops")
      .select("*")
      .eq("owner_id", req.user.id)
      .single();

    if (error || !data) return res.status(404).json({ message: "Shop not found" });

    res.json(mapShopLogo(data));
  } catch (err) {
    console.error("GET SHOP ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

/* ======================= UPDATE SHOP ======================= */
app.put("/seller/shop", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { name, description, logo } = req.body;

    const updateObj = {};
    if (name) updateObj.name = name;
    if (description) updateObj.description = description;
    if (logo) updateObj.logo = logo;

    const { data, error } = await supabase
      .from("shops")
      .update(updateObj)
      .eq("owner_id", req.user.id)
      .select()
      .single();

    if (error) throw error;

    res.json(mapShopLogo(data));
  } catch (err) {
    console.error("UPDATE SHOP ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

/* ======================= SELLER PRODUCTS LIST ======================= */
app.get("/seller/products", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { data: shop } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", req.user.id)
      .single();

    if (!shop) return res.status(404).json({ message: "Shop not found" });

    const { data, error } = await supabase
      .from("products")
      .select(`
        id,
        name,
        price,
        image,
        description,
        category_id,
        created_at,
        product_variants (
          id,
          size,
          color,
          price,
          stock
        )
      `)
      .eq("shop_id", shop.id)
      .order("created_at", { ascending: false });

    if (error) throw error;

    // Map ảnh sản phẩm chính
    const mapped = data.map(product => ({
      ...mapProductImage(product),
      product_variants: product.product_variants || [],
    }));

    res.json(mapped);
  } catch (err) {
    console.error("SELLER PRODUCTS ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});
/* ======================= ADD PRODUCT ======================= */
app.post("/seller/products", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { category_id, name, description, price, image } = req.body;
    if (!name) return res.status(400).json({ message: "Name required" });

    const { data: shop, error: shopError } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", req.user.id)
      .single();

    // Kiểm tra shop tồn tại
    if (shopError || !shop) {
      console.warn(`Seller ${req.user.id} không có shop nào`);
      return res.status(403).json({
        message: "Bạn chưa có cửa hàng. Vui lòng đăng ký cửa hàng trước."
      });
    }

    const { data, error } = await supabase
      .from("products")
      .insert({
        shop_id: shop.id,   // giờ đã an toàn
        category_id,
        name,
        description,
        price: price || 0,
        image,
      })
      .select()
      .single();

    if (error) throw error;

    res.json(mapProductImage(data));
  } catch (err) {
    console.error("ADD PRODUCT ERROR:", err);
    res.status(500).json({ message: "Cannot add product", detail: err.message });
  }
});

/* ======================= UPDATE PRODUCT ======================= */
app.put("/seller/products/:id", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { name, description, price, image, category_id } = req.body;

    const { data: shop } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", req.user.id)
      .single();

    const { data: product } = await supabase
      .from("products")
      .select("shop_id")
      .eq("id", req.params.id)
      .single();

    if (!product || product.shop_id !== shop.id) return res.status(403).json({ message: "Not your product" });

    const updateObj = {};
    if (name) updateObj.name = name;
    if (description) updateObj.description = description;
    if (price !== undefined) updateObj.price = price;
    if (image) updateObj.image = image;
    if (category_id) updateObj.category_id = category_id;

    // Sau khi update
const { data, error } = await supabase
  .from("products")
  .update(updateObj)
  .eq("id", req.params.id)
  .select()
  .single();

res.json(mapProductImage(data));
  } catch (err) {
    console.error("UPDATE PRODUCT ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

/* ======================= DELETE PRODUCT ======================= */
app.delete("/seller/products/:id", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { data: shop } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", req.user.id)
      .single();

    // Kiểm tra sản phẩm thuộc shop
    const { data: product } = await supabase
      .from("products")
      .select("shop_id")
      .eq("id", req.params.id)
      .single();

    if (!product || product.shop_id !== shop.id) {
      return res.status(403).json({ message: "Not your product" });
    }

    const { error } = await supabase
      .from("products")
      .delete()
      .eq("id", req.params.id);

    if (error) throw error;

    res.json({ message: "Product deleted" });
  } catch (err) {
    console.error("DELETE PRODUCT ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});
/* ======================= ADD PRODUCT VARIANT ======================= */
app.post("/seller/products/:product_id/variants", authMiddleware(["seller"]), async (req, res) => {
  try {
    const productId = Number(req.params.product_id); // ← Quan trọng: ép kiểu number

    if (isNaN(productId) || productId <= 0) {
      return res.status(400).json({ message: "product_id không hợp lệ" });
    }

    const { size, color, price, stock, image } = req.body;

    // Validation chi tiết hơn
    if (price == null || stock == null) {
      return res.status(400).json({ 
        message: "Cần cung cấp price và stock",
        required: ["price", "stock"]
      });
    }

    // Ép kiểu number cho các trường số (Supabase rất nghiêm với kiểu dữ liệu)
    const parsedPrice = Number(price);
    const parsedStock = Number(stock);

    if (isNaN(parsedPrice) || parsedPrice < 0) {
      return res.status(400).json({ message: "Price phải là số không âm" });
    }

    if (isNaN(parsedStock) || parsedStock < 0) {
      return res.status(400).json({ message: "Stock phải là số nguyên không âm" });
    }

    // Log để debug (có thể xóa sau khi test xong)
    console.log(`[ADD VARIANT] User: ${req.user.id} | Product: ${productId}`);
    console.log("Body:", { size, color, price: parsedPrice, stock: parsedStock, image });

    // 1. Lấy shop của seller hiện tại
    const { data: shop, error: shopError } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", req.user.id)
      .single();

    if (shopError || !shop) {
      return res.status(403).json({ 
        message: "Bạn chưa sở hữu cửa hàng nào hoặc không có quyền seller" 
      });
    }

    // 2. Kiểm tra sản phẩm tồn tại và thuộc shop của seller
    const { data: product, error: productError } = await supabase
      .from("products")
      .select("id, shop_id")
      .eq("id", productId)
      .single();

    if (productError || !product) {
      return res.status(404).json({ message: "Sản phẩm không tồn tại" });
    }

    if (product.shop_id !== shop.id) {
      return res.status(403).json({ message: "Sản phẩm không thuộc cửa hàng của bạn" });
    }

    // 3. Thêm variant
    const { data: newVariant, error: insertError } = await supabase
      .from("product_variants")
      .insert({
        product_id: productId,
        size: size || null,           // cho phép null nếu không gửi
        color: color || null,
        price: parsedPrice,
        stock: parsedStock,
        image: image || null,
      })
      .select(`
        id,
        product_id,
        size,
        color,
        price,
        stock,
        image
      `)
      .single();

    if (insertError) {
      console.error("Supabase insert error:", insertError);
      // Lỗi phổ biến: trùng unique, giá trị không hợp lệ, foreign key...
      return res.status(400).json({ 
        message: "Không thể thêm variant",
        error: insertError.message,
        hint: insertError.hint || "Kiểm tra lại dữ liệu"
      });
    }

    res.status(201).json({
      message: "Đã thêm biến thể thành công",
      variant: newVariant
    });

  } catch (err) {
    console.error("ADD VARIANT CRASH:", err);
    res.status(500).json({ 
      message: "Lỗi server khi thêm biến thể",
      error: err.message 
    });
  }
});

/* ======================= UPDATE PRODUCT VARIANT ======================= */
app.put("/seller/variants/:id", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { size, color, price, stock, image } = req.body;

    const { data: variant } = await supabase
      .from("product_variants")
      .select("product_id, products ( shop_id )")
      .eq("id", req.params.id)
      .single();

    const { data: shop } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", req.user.id)
      .single();

    if (!variant || variant.products.shop_id !== shop.id) return res.status(403).json({ message: "Not your variant" });

    const updateObj = {};
    if (size) updateObj.size = size;
    if (color) updateObj.color = color;
    if (price) updateObj.price = price;
    if (stock !== undefined) updateObj.stock = stock;
    if (image) updateObj.image = image;

    const { data, error } = await supabase
      .from("product_variants")
      .update(updateObj)
      .eq("id", req.params.id)
      .select()
      .single();

    if (error) throw error;

    res.json(data);
  } catch (err) {
    console.error("UPDATE VARIANT ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

/* ======================= DELETE PRODUCT VARIANT ======================= */
app.delete("/seller/variants/:id", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { data: variant } = await supabase
      .from("product_variants")
      .select("product_id, products ( shop_id )")
      .eq("id", req.params.id)
      .single();

    const { data: shop } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", req.user.id)
      .single();

    if (!variant || variant.products.shop_id !== shop.id) return res.status(403).json({ message: "Not your variant" });

    const { error } = await supabase.from("product_variants").delete().eq("id", req.params.id);

    if (error) throw error;

    res.json({ message: "Variant deleted" });
  } catch (err) {
    console.error("DELETE VARIANT ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

/* ======================= SELLER ORDERS LIST - PHIÊN BẢN HOÀN HẢO ======================= */
app.get("/seller/orders", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { data: shop } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", req.user.id)
      .single();

    if (!shop) return res.status(404).json({ message: "Shop not found" });

    // Lấy dữ liệu với !inner để filter chính xác shop_id
    // KHÔNG DÙNG .order() ở đây để tránh lỗi PGRST100
    const { data: orderItems, error } = await supabase
      .from("order_items")
      .select(`
        id,
        quantity,
        price,
        variant_id,
        order_id,
        product_variants!inner (
          size,
          color,
          products!inner (
            name,
            image
          )
        ),
        orders!inner (
          id,
          created_at,
          status,
          total_price,
          address_id,
          user_id,
          payments (
            status,
            method
          ),
          addresses (
            full_name,
            phone,
            address
          ),
          users (
            name,
            phone
          )
        )
      `)
      .eq("product_variants.products.shop_id", shop.id);

    if (error) {
      console.error("SUPABASE QUERY ERROR:", error);
      throw error;
    }

    if (!orderItems || orderItems.length === 0) {
      return res.json([]);
    }

    // Group by order_id
    const ordersMap = {};

    orderItems.forEach(item => {
      const order = item.orders;
      const orderId = order.id;

      if (!ordersMap[orderId]) {
        ordersMap[orderId] = {
          id: order.id,
          created_at: order.created_at,
          status: order.status,
          total_price: order.total_price,
          address: order.addresses || { full_name: "Không rõ", phone: "", address: "" },
          customer: order.users || { name: "Khách lẻ", phone: "" },
          payment: order.payments?.[0] || { status: "pending", method: "cod" },
          items: [],
        };
      }

      const product = item.product_variants.products;
      const variant = item.product_variants;

      ordersMap[orderId].items.push({
        id: item.id,
        quantity: item.quantity,
        price: item.price,
        variant_id: item.variant_id,
        size: variant.size || null,
        color: variant.color || null,
        product_name: product.name || "Sản phẩm",
        product_image: product.image ? mapProductImage(product).image : null,
      });
    });

    // SORT THỦ CÔNG theo created_at giảm dần (mới nhất trước)
    const orders = Object.values(ordersMap)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    res.json(orders);
  } catch (err) {
    console.error("SELLER ORDERS ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});
/* ======================= SELLER UPDATE ORDER STATUS - PHIÊN BẢN CUỐI CÙNG ======================= */
/* ======================= SELLER CẬP NHẬT TRẠNG THÁI ĐƠN - TỰ ĐỘNG TÍNH DOANH THU KHI SHIPPED ======================= */
app.put("/seller/orders/:id/status", authMiddleware(["seller"]), async (req, res) => {
  try {
    const { status } = req.body;
    if (!["shipped", "cancelled"].includes(status)) {
      return res.status(400).json({ message: "Trạng thái không hợp lệ" });
    }

    const orderId = req.params.id;

    // 1. Lấy shop của seller
    const { data: shop } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", req.user.id)
      .single();

    if (!shop) return res.status(404).json({ message: "Không tìm thấy cửa hàng" });

    // 2. Lấy thông tin đơn hàng để lấy total_price
    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select("status, total_price")
      .eq("id", orderId)
      .single();

    if (orderError || !order) {
      return res.status(404).json({ message: "Đơn hàng không tồn tại" });
    }

    // 3. Kiểm tra quyền: đơn có sản phẩm của shop này không?
    const { data: orderItem } = await supabase
      .from("order_items")
      .select("variant_id")
      .eq("order_id", orderId)
      .limit(1)
      .maybeSingle();

    if (!orderItem) {
      return res.status(404).json({ message: "Đơn hàng trống" });
    }

    const { data: variant } = await supabase
      .from("product_variants")
      .select("product_id")
      .eq("id", orderItem.variant_id)
      .maybeSingle();

    if (!variant) {
      return res.status(404).json({ message: "Không tìm thấy sản phẩm" });
    }

    const { data: product } = await supabase
      .from("products")
      .select("shop_id")
      .eq("id", variant.product_id)
      .maybeSingle();

    if (!product || product.shop_id !== shop.id) {
      return res.status(403).json({ message: "Đây không phải đơn hàng của bạn" });
    }

          if (status === "shipped") {
        if (order.status === "shipped") {
          return res.json({ message: "Đơn đã được giao trước đó" });
        }

        const platformFee = order.total_price * 0.05;   // 5% cho sàn
        const shopRevenue = order.total_price * 0.95;   // 95% cho shop

        // 1. Cộng tiền cho shop
        const { data: currentShop, error: shopError } = await supabase
          .from("shops")
          .select("balance")
          .eq("id", shop.id)
          .single();

        if (shopError || !currentShop) {
          return res.status(500).json({ message: "Lỗi lấy balance shop" });
        }

        const newShopBalance = Number(currentShop.balance || 0) + shopRevenue;

        const { error: shopUpdateError } = await supabase
          .from("shops")
          .update({ balance: newShopBalance })
          .eq("id", shop.id);

        if (shopUpdateError) throw shopUpdateError;

        // 2. Cộng phí 5% vào platform_balance (giả sử dùng 1 bản ghi cố định, ví dụ shop id = 1 là sàn)
        // Hoặc tốt hơn: tạo 1 row đặc biệt trong shops để làm "platform account"
        // Ở đây mình dùng cách đơn giản: cập nhật tất cả platform_balance + phí (nếu chỉ có 1 row)

        // Cách an toàn: giả sử bạn tạo 1 shop "Platform" với id = 1
        const PLATFORM_SHOP_ID = 1; // Bạn tạo thủ công 1 shop tên "Platform" trong DB

        const { error: platformError } = await supabase
          .from("shops")
          .update({ balance: supabase.raw('balance + ?', [platformFee]) })
          .eq("id", PLATFORM_SHOP_ID);

        if (platformError) {
          console.error("LỖI CỘNG TIỀN SÀN:", platformError);
          // Không throw để không ảnh hưởng shop
        }

        console.log(`Đơn #${orderId} → Shop nhận ${shopRevenue.toLocaleString()}₫ | Sàn thu ${platformFee.toLocaleString()}₫`);
      }

    // 5. Cập nhật trạng thái đơn hàng
    const { error: updateError } = await supabase
      .from("orders")
      .update({ status })
      .eq("id", orderId);

    if (updateError) throw updateError;

    res.json({ 
      message: status === "shipped" 
        ? "Đã giao hàng thành công! Doanh thu đã được chuyển cho shop" 
        : "Đơn hàng đã được hủy"
    });
  } catch (err) {
    console.error("SELLER UPDATE ORDER STATUS ERROR:", err);
    res.status(500).json({ message: "Lỗi server" });
  }
});
/* ======================= ADMIN ROUTES ======================= */

// Dashboard tổng quan
app.get("/admin/dashboard", authMiddleware(["admin"]), async (req, res) => {
  try {
    const [
      { count: totalUsers },
      { count: totalSellers },
      { count: totalProducts },
      { count: totalOrders },
      { data: todayOrders },
      { data: completedOrders },
      { data: platformShop },
    ] = await Promise.all([
      supabase.from("users").select("*", { count: "exact", head: true }),
      supabase.from("users").select("*", { count: "exact", head: true }).eq("role", "seller"),
      supabase.from("products").select("*", { count: "exact", head: true }),
      supabase.from("orders").select("*", { count: "exact", head: true }),
      supabase.from("orders").select("total_price").gte("created_at", new Date().toISOString().split("T")[0]),
      supabase.from("orders").select("total_price").eq("status", "completed"),
      supabase.from("shops").select("balance").eq("id", 1).single(), // id=1 là shop Platform
    ]);

    const todayRevenue = todayOrders.reduce((sum, o) => sum + o.total_price, 0) || 0;
    const totalRevenue = completedOrders.reduce((sum, o) => sum + o.total_price, 0) || 0;
    const platformRevenue = platformShop?.balance || 0; // Đây là tiền sàn

    res.json({
      totalUsers,
      totalSellers,
      totalProducts,
      totalOrders,
      todayRevenue,
      totalRevenue,
      platformRevenue,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});
// Quản lý Users
app.get("/admin/users", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { page = 1, limit = 20, search } = req.query;
    let query = supabase.from("users").select("id, email, name, phone, role, is_active, created_at");

    if (search) {
      query = query.or(`email.ilike.%${search}%,name.ilike.%${search}%`);
    }

    const { data, count } = await query
      .order("created_at", { ascending: false })
      .range((page - 1) * limit, page * limit - 1);

    res.json({ data, total: count || 0 });
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
});

app.put("/admin/users/:id/toggle-active", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { data: user } = await supabase.from("users").select("is_active").eq("id", req.params.id).single();
    const { data } = await supabase
      .from("users")
      .update({ is_active: !user.is_active })
      .eq("id", req.params.id)
      .select("id, is_active")
      .single();
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
});

app.put("/admin/users/:id/role", authMiddleware(["admin"]), async (req, res) => {
  const { role } = req.body;
  if (!["customer", "seller", "admin"].includes(role)) {
    return res.status(400).json({ message: "Invalid role" });
  }
  const { data } = await supabase
    .from("users")
    .update({ role })
    .eq("id", req.params.id)
    .select("id, role")
    .single();
  res.json(data);
});

// Quản lý Products (xem tất cả + xóa)
app.get("/admin/products", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { data } = await supabase
      .from("products")
      .select("id, name, price, image, created_at, shops(name)")
      .order("created_at", { ascending: false });
    res.json(mapProductsImage(data));
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
});

app.delete("/admin/products/:id", authMiddleware(["admin"]), async (req, res) => {
  try {
    await supabase.from("product_variants").delete().eq("product_id", req.params.id);
    await supabase.from("products").delete().eq("id", req.params.id);
    res.json({ message: "Product deleted" });
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
});

// Quản lý Orders (xem tất cả)
app.get("/admin/orders", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { data } = await supabase
      .from("orders")
      .select("id, status, total_price, created_at, users(name, email)")
      .order("created_at", { ascending: false });
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
});

/* ======================= ADMIN VOUCHER ROUTES ======================= */

// Lấy danh sách voucher
app.get("/admin/vouchers", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("vouchers")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("GET VOUCHERS ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// Tạo voucher mới
app.post("/admin/vouchers", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { code, discount_percent, max_discount, min_order, expired_at } = req.body;

    if (!code || !discount_percent || !expired_at) {
      return res.status(400).json({ message: "Thiếu thông tin bắt buộc" });
    }

    if (discount_percent < 1 || discount_percent > 100) {
      return res.status(400).json({ message: "Phần trăm giảm phải từ 1 đến 100" });
    }

    const { data: existed } = await supabase
      .from("vouchers")
      .select("id")
      .eq("code", code.toUpperCase())
      .single();

    if (existed) {
      return res.status(400).json({ message: "Mã voucher đã tồn tại" });
    }

    const { data, error } = await supabase
      .from("vouchers")
      .insert({
        code: code.toUpperCase(),
        discount_percent,
        max_discount: max_discount || null,
        min_order: min_order || null,
        expired_at,
      })
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("CREATE VOUCHER ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// Cập nhật voucher
app.put("/admin/vouchers/:id", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { code, discount_percent, max_discount, min_order, expired_at } = req.body;

    const updateObj = {};
    if (code) updateObj.code = code.toUpperCase();
    if (discount_percent) updateObj.discount_percent = discount_percent;
    if (max_discount !== undefined) updateObj.max_discount = max_discount || null;
    if (min_order !== undefined) updateObj.min_order = min_order || null;
    if (expired_at) updateObj.expired_at = expired_at;

    const { data, error } = await supabase
      .from("vouchers")
      .update(updateObj)
      .eq("id", req.params.id)
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("UPDATE VOUCHER ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// Xóa voucher
app.delete("/admin/vouchers/:id", authMiddleware(["admin"]), async (req, res) => {
  try {
    const { error } = await supabase
      .from("vouchers")
      .delete()
      .eq("id", req.params.id);

    if (error) throw error;
    res.json({ message: "Voucher deleted" });
  } catch (err) {
    console.error("DELETE VOUCHER ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});
// ÁP DỤNG VOUCHER
app.post("/vouchers/apply", authMiddleware(), async (req, res) => {
  try {
    const { code, subtotal } = req.body;
    if (!code || subtotal == null) {
      return res.status(400).json({ message: "Thiếu mã hoặc tổng tiền" });
    }

    const { data: voucher, error } = await supabase
      .from("vouchers")
      .select("*")
      .eq("code", code.toUpperCase())
      .single();

    if (error || !voucher) {
      return res.status(404).json({ message: "Voucher không tồn tại" });
    }

    // Kiểm tra hết hạn
    if (new Date(voucher.expired_at) < new Date()) {
      return res.status(400).json({ message: "Voucher đã hết hạn" });
    }

    // Kiểm tra đơn tối thiểu
    if (voucher.min_order && subtotal < voucher.min_order) {
      return res.status(400).json({
        message: `Đơn hàng cần tối thiểu ${voucher.min_order.toLocaleString()}₫ để dùng voucher này`,
      });
    }

    // Tính giảm giá
    let discount = (subtotal * voucher.discount_percent) / 100;
    if (voucher.max_discount && discount > voucher.max_discount) {
      discount = voucher.max_discount;
    }

    res.json({
      voucher,
      discount_amount: Math.floor(discount),
    });
  } catch (err) {
    console.error("APPLY VOUCHER ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
});
/* ======================= CHAT APIs ======================= */

// GET: Lấy lịch sử tin nhắn của một sản phẩm
/* ======================= CHAT APIs - PHIÊN BẢN ĐÃ SỬA LỖI ======================= */

/* ======================= CHAT APIs - PHIÊN BẢN ĐƠN GIẢN CHO ĐỒ ÁN ======================= */

// GET: Lấy tin nhắn (chỉ cần đăng nhập là được xem)
app.get("/chat/messages/:productId", authMiddleware(), async (req, res) => {
  try {
    const { productId } = req.params;

    // Không kiểm tra quyền mua hàng nữa - chỉ cần đăng nhập
    const { data: messages, error } = await supabase
      .from("messages")
      .select(`
        id,
        message,
        created_at,
        sender_id,
        users!sender_id (name, avatar)
      `)
      .eq("product_id", productId)
      .order("created_at", { ascending: true });

    if (error) throw error;

    // Lấy tên shop để hiển thị
    const { data: product } = await supabase
      .from("products")
      .select("shops(name, owner_id)")
      .eq("id", productId)
      .single();

    const shopOwnerId = product?.shops?.owner_id || null;
    const shopName = product?.shops?.name || "Cửa hàng";

    const formatted = messages.map(m => ({
      _id: m.id,
      text: m.message,
      createdAt: m.created_at,
      user: {
        _id: m.sender_id,
        name: m.users?.name || (m.sender_id === shopOwnerId ? shopName : "Khách hàng"),
        avatar: m.users?.avatar || null,
      },
    }));

    res.json(formatted);
  } catch (err) {
    console.error("GET CHAT MESSAGES ERROR:", err);
    res.status(500).json({ message: "Lỗi server" });
  }
});

// POST: Gửi tin nhắn (chỉ cần đăng nhập)
app.post("/chat/send", authMiddleware(), async (req, res) => {
  try {
    const { product_id, message } = req.body;
    const sender_id = req.user.id;

    if (!product_id || !message?.trim()) {
      return res.status(400).json({ message: "Thiếu dữ liệu" });
    }

    // Kiểm tra sản phẩm tồn tại
    const { data: product } = await supabase
      .from("products")
      .select("id, shops(name, owner_id)")
      .eq("id", product_id)
      .single();

    if (!product) {
      return res.status(404).json({ message: "Sản phẩm không tồn tại" });
    }

    // Gửi tin nhắn - không cần kiểm tra đã mua
    const { data: newMsg, error } = await supabase
      .from("messages")
      .insert({
        product_id,
        sender_id,
        message: message.trim(),
      })
      .select(`
        id,
        message,
        created_at,
        sender_id,
        users!sender_id (name, avatar)
      `)
      .single();

    if (error) throw error;

    const shopOwnerId = product.shops.owner_id;
    const shopName = product.shops.name;

    const formatted = {
      _id: newMsg.id,
      text: newMsg.message,
      createdAt: newMsg.created_at,
      user: {
        _id: newMsg.sender_id,
        name: newMsg.users?.name || (newMsg.sender_id === shopOwnerId ? shopName : "Khách hàng"),
        avatar: newMsg.users?.avatar || null,
      },
    };

    res.json({ success: true, message: formatted });
  } catch (err) {
    console.error("SEND MESSAGE ERROR:", err);
    res.status(500).json({ message: "Lỗi gửi tin nhắn" });
  }
});

// GET: Danh sách chat của user (buyer hoặc seller)
app.get("/chat/list", authMiddleware(), async (req, res) => {
  try {
    const userId = req.user.id;

    // Bước 1: Lấy tất cả product_id mà user là sender
    const { data: sentMessages, error: sentError } = await supabase
      .from("messages")
      .select("product_id")
      .eq("sender_id", userId);

    if (sentError) throw sentError;

    // Bước 2: Lấy tất cả product_id mà user là seller (owner shop)
    const { data: ownedShops } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", userId);

    let ownedProductIds = [];
    if (ownedShops && ownedShops.length > 0) {
      const shopIds = ownedShops.map(s => s.id);
      const { data: ownedProducts } = await supabase
        .from("products")
        .select("id")
        .in("shop_id", shopIds);

      ownedProductIds = ownedProducts ? ownedProducts.map(p => p.id) : [];
    }

    // Bước 3: Gộp tất cả product_id duy nhất mà user liên quan
    const sentProductIds = sentMessages ? sentMessages.map(m => m.product_id) : [];
    const allProductIds = [...new Set([...sentProductIds, ...ownedProductIds])];

    if (allProductIds.length === 0) {
      return res.json([]);
    }

    // Bước 4: Lấy tin nhắn mới nhất cho từng product + thông tin sản phẩm
    const { data: latestMessages, error: latestError } = await supabase
      .from("messages")
      .select(`
        product_id,
        created_at,
        products!inner (
          id,
          name,
          image,
          shops!inner (
            id,
            name,
            owner_id
          )
        )
      `)
      .in("product_id", allProductIds)
      .order("created_at", { ascending: false });

    if (latestError) throw latestError;

    // Bước 5: Group và lấy tin nhắn mới nhất cho mỗi product
    const chatMap = new Map();

    latestMessages.forEach(msg => {
      const p = msg.products;
      const shop = p.shops;
      const key = p.id;

      if (!chatMap.has(key)) {
        chatMap.set(key, {
          product_id: p.id,
          product_name: p.name,
          product_image: p.image ? `${SUPABASE_IMAGE_BASE}${p.image}` : null,
          shop_name: shop.name,
          seller_id: shop.owner_id,
          partner_name: shop.owner_id === userId ? "Khách hàng" : shop.name,
          last_message_at: msg.created_at,
        });
      }
    });

    const chatList = Array.from(chatMap.values())
      .sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at));

    res.json(chatList);
  } catch (err) {
    console.error("GET CHAT LIST ERROR:", err);
    res.status(500).json({ message: "Lỗi tải danh sách chat" });
  }
});
/* ======================= START ======================= */
app.listen(3000, "0.0.0.0", () => {
  console.log("🚀 API running: http://localhost:3000");
});
