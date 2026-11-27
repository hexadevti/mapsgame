-- OsmBuilder (ModuleScript em ServerStorage): monta no Workspace uma área do OpenStreetMap exportada por
-- tools/roblox/export.mjs + to-luau.mjs (MapsGame). Coordenadas chegam em metros (x = leste, z = sul);
-- S converte para studs (personagem ~1,8 m). O relevo vira Terrain; prédios, vias e árvores assentam nele.
local HttpService = game:GetService("HttpService")

local M = {}
local S = 3
M.S = S

local function getRoot()
	local r = workspace:FindFirstChild("OSM_Area")
	if not r then
		r = Instance.new("Model")
		r.Name = "OSM_Area"
		r.ModelStreamingMode = Enum.ModelStreamingMode.Nonatomic
		r.Parent = workspace
	end
	return r
end

local function folder(name)
	local root = getRoot()
	local f = root:FindFirstChild(name)
	if not f then
		f = Instance.new("Folder")
		f.Name = name
		f.Parent = root
	end
	return f
end

local function part(cls, size, cf, color, mat, parent)
	local p = Instance.new(cls)
	p.Anchored = true
	p.CanTouch = false
	p.CanQuery = true
	p.TopSurface = Enum.SurfaceType.Smooth
	p.BottomSurface = Enum.SurfaceType.Smooth
	p.Size = size
	p.CFrame = cf
	p.Color = color
	p.Material = mat
	p.Parent = parent
	return p
end

---------------------------------------------------------------- relevo
-- grade em metros: x0, z0, passo, n (n x n), alturas acima de "base" codificadas em 2 caracteres base64 (0,25 m)
local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local DEC = {}
for i = 1, 64 do DEC[string.byte(B64, i)] = i - 1 end

local G -- {x0, z0, step, n, h = {...}}
local function loadGrid()
	if G then return G end
	local root = getRoot()
	local enc = root:GetAttribute("ElevData")
	if not enc then return nil end
	local n = root:GetAttribute("ElevN")
	local h = table.create(n * n)
	for i = 1, n * n do
		local a, b = string.byte(enc, 2 * i - 1, 2 * i)
		h[i] = (DEC[a] * 64 + DEC[b]) * 0.25
	end
	-- o DEM do Terrarium (SRTM no Brasil) é modelo de SUPERFÍCIE: soma prédios ao chão. Abertura morfológica
	-- (mínimo, depois máximo, num disco de raio ElevOpen células) remove lombadas de quarteirões verticalizados e
	-- preserva vales. Com 10 m/célula, raio 9 (90 m) deixa a Av. Paulista plana e mantém o vale da 9 de Julho.
	local rad = root:GetAttribute("ElevOpen") or math.floor(90 / root:GetAttribute("ElevStep") + 0.5)
	if rad > 0 then
		local function filt(src, f)
			local o = table.create(n * n)
			for j = 0, n - 1 do
				for i = 0, n - 1 do
					local v = src[j * n + i + 1]
					for dj = -rad, rad do
						for di = -rad, rad do
							local ii, jj = i + di, j + dj
							if ii >= 0 and ii < n and jj >= 0 and jj < n and di * di + dj * dj <= rad * rad then
								v = f(v, src[jj * n + ii + 1])
							end
						end
					end
					o[j * n + i + 1] = v
				end
			end
			return o
		end
		h = filt(filt(h, math.min), math.max)
	end
	-- suavização (filtro 1-2-1 em 3x3): tira o degrau da abertura e o ruído de ~0,5 m que faceta o Terrain
	for _ = 1, root:GetAttribute("ElevSmooth") or 3 do
		local o = table.create(n * n)
		for j = 0, n - 1 do
			for i = 0, n - 1 do
				local s, c = 0, 0
				for dj = -1, 1 do
					for di = -1, 1 do
						local ii, jj = i + di, j + dj
						if ii >= 0 and ii < n and jj >= 0 and jj < n then
							local w = (di == 0 and 2 or 1) * (dj == 0 and 2 or 1)
							s += h[jj * n + ii + 1] * w
							c += w
						end
					end
				end
				o[j * n + i + 1] = s / c
			end
		end
		h = o
	end
	G = { x0 = root:GetAttribute("ElevX0"), z0 = root:GetAttribute("ElevZ0"), step = root:GetAttribute("ElevStep"), n = n, h = h }
	return G
end

function M.setElevation(x0, z0, step, n, base, enc)
	local root = getRoot()
	root:SetAttribute("ElevX0", x0)
	root:SetAttribute("ElevZ0", z0)
	root:SetAttribute("ElevStep", step)
	root:SetAttribute("ElevN", n)
	root:SetAttribute("ElevBase", base) -- altitude (m) do zero do Roblox
	root:SetAttribute("ElevData", enc)
	G = nil
	loadGrid()
end
function M.reload()
	G = nil
	return loadGrid()
end

-- altura do chão em metros (bilinear), coordenadas em metros
local function Hm(x, z)
	local g = loadGrid()
	if not g then return 0 end
	local fx = math.clamp((x - g.x0) / g.step, 0, g.n - 1.001)
	local fz = math.clamp((z - g.z0) / g.step, 0, g.n - 1.001)
	local i, j = math.floor(fx), math.floor(fz)
	fx, fz = fx - i, fz - j
	local n, h = g.n, g.h
	local k = j * n + i + 1
	return (h[k] * (1 - fx) + h[k + 1] * fx) * (1 - fz) + (h[k + n] * (1 - fx) + h[k + n + 1] * fx) * fz
end
M.Hm = Hm
-- altura do chão em studs, coordenadas em studs
local function Hs(xs, zs)
	return Hm(xs / S, zs / S) * S
end
M.Hs = Hs

---------------------------------------------------------------- polígonos
local function inPoly(p, x, z)
	local c, n = false, #p // 2
	local j = n
	for i = 1, n do
		local xi, zi, xj, zj = p[2 * i - 1], p[2 * i], p[2 * j - 1], p[2 * j]
		if (zi > z) ~= (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi then c = not c end
		j = i
	end
	return c
end

local function bbox(p)
	local a, b, c, d = math.huge, math.huge, -math.huge, -math.huge
	for i = 1, #p, 2 do
		a, b = math.min(a, p[i]), math.min(b, p[i + 1])
		c, d = math.max(c, p[i]), math.max(d, p[i + 1])
	end
	return { a, b, c, d }
end

-- áreas verdes e água viram material do Terrain; ficam guardadas no modelo até M.terrain rodar
local function storePolys(key, list)
	local root = getRoot()
	local cur = root:GetAttribute(key)
	local all = cur and HttpService:JSONDecode(cur) or {}
	for _, p in list do table.insert(all, p) end
	root:SetAttribute(key, HttpService:JSONEncode(all))
end
function M.green(list) storePolys("GreenPolys", list) end
function M.water(list) storePolys("WaterPolys", list) end

---------------------------------------------------------------- terreno
local CITY = Enum.Material.Pavement
local GRASS = Enum.Material.Grass
local WATER = Enum.Material.Water
local AIR = Enum.Material.Air

function M.terrainColors()
	local T = workspace.Terrain
	T:SetMaterialColor(CITY, Color3.fromRGB(150, 147, 140))
	T:SetMaterialColor(GRASS, Color3.fromRGB(88, 124, 62))
	T.WaterColor = Color3.fromRGB(40, 84, 96)
	T.WaterTransparency = 0.6
	T.WaterWaveSize = 0.05
	T.WaterWaveSpeed = 4
	T.Decoration = false
end

-- preenche o terreno na faixa de colunas [slice-1, slice] de "slices" (para não travar o Studio)
function M.terrain(slice, slices)
	local g = loadGrid()
	assert(g, "chame M.setElevation antes")
	local root = getRoot()
	local greens = HttpService:JSONDecode(root:GetAttribute("GreenPolys") or "[]")
	local waters = HttpService:JSONDecode(root:GetAttribute("WaterPolys") or "[]")
	local gb, wb = {}, {}
	for i, p in greens do gb[i] = bbox(p) end
	for i, p in waters do wb[i] = bbox(p) end
	local function matAt(x, z) -- metros
		for i, p in waters do
			local b = wb[i]
			if x >= b[1] and x <= b[3] and z >= b[2] and z <= b[4] and inPoly(p, x, z) then return WATER end
		end
		for i, p in greens do
			local b = gb[i]
			if x >= b[1] and x <= b[3] and z >= b[2] and z <= b[4] and inPoly(p, x, z) then return GRASS end
		end
		return CITY
	end

	local R = 4 -- resolução do voxel (studs)
	local minS = g.x0 * S
	local maxS = (g.x0 + g.step * (g.n - 1)) * S
	local nv = math.floor((maxS - minS) / R)
	local per = math.ceil(nv / slices)
	local i0, i1 = (slice - 1) * per, math.min(slice * per, nv) - 1
	local BLK = 16
	local T = workspace.Terrain
	local done = 0
	for bi = i0, i1, BLK do
		for bk = 0, nv - 1, BLK do
			local ni, nk = math.min(BLK, i1 - bi + 1), math.min(BLK, nv - bk)
			-- alturas e materiais das colunas do bloco
			local hs, ms = {}, {}
			local lo, hi = math.huge, -math.huge
			for a = 1, ni do
				hs[a], ms[a] = {}, {}
				for c = 1, nk do
					local xs = minS + (bi + a - 0.5) * R
					local zs = minS + (bk + c - 0.5) * R
					local h = Hs(xs, zs)
					local mt = matAt(xs / S, zs / S)
					if mt == WATER then h -= 1.2 end -- lâmina d'água um pouco abaixo do chão
					hs[a][c], ms[a][c] = h, mt
					lo, hi = math.min(lo, h), math.max(hi, h)
				end
			end
			local y0 = math.floor((lo - 10) / R) * R
			local ny = math.ceil((hi + 2 - y0) / R)
			local mats, occ = table.create(ni), table.create(ni)
			for a = 1, ni do
				mats[a], occ[a] = table.create(ny), table.create(ny)
				for y = 1, ny do
					local mr, orow = table.create(nk), table.create(nk)
					local yb = y0 + (y - 1) * R
					for c = 1, nk do
						-- -R/2: medido por raycast, a superfície do Terrain fica ~meio voxel acima da ocupância;
						-- -0,6 extra para o chão não aflorar sobre o asfalto (vias têm 1,7 stud abaixo do chão)
						local o = math.clamp((hs[a][c] - R * 0.5 - 0.6 - yb) / R, 0, 1)
						if o <= 0 then
							mr[c], orow[c] = AIR, 0
						else
							local mt = ms[a][c]
							-- água só na camada de cima; embaixo é chão
							if mt == WATER and hs[a][c] - yb < R * 0.6 then
								mr[c] = WATER
							elseif mt == WATER then
								mr[c] = CITY
							else
								mr[c] = mt
							end
							orow[c] = o
						end
					end
					mats[a][y], occ[a][y] = mr, orow
				end
			end
			local reg = Region3.new(Vector3.new(minS + bi * R, y0, minS + bk * R), Vector3.new(minS + (bi + ni) * R, y0 + ny * R, minS + (bk + nk) * R))
			T:WriteVoxels(reg, R, mats, occ)
			done += 1
			if done % 8 == 0 then task.wait() end
		end
	end
	return done
end

---------------------------------------------------------------- vias
local ASPHALT = Color3.fromRGB(58, 58, 62)
local FOOT = Color3.fromRGB(176, 170, 160)
local MAXSEG = 6 * S -- vias quebradas em trechos curtos para acompanhar o relevo

function M.roads(list)
	local f = folder("Roads")
	for _, r in list do
		local w, foot, pts = r[1] * S, r[2] == 1, r[3]
		local off = foot and 0.85 or 0.7 -- topo da via acima do chão (studs)
		local th = 2.4 -- grossa o bastante para não deixar vão onde o Terrain arredonda o relevo
		local col = foot and FOOT or ASPHALT
		local mat = foot and Enum.Material.Pavement or Enum.Material.Asphalt
		-- pontos densificados em studs, já com altura do chão
		local P = {}
		local n = #pts // 2
		for i = 1, n do
			local x, z = pts[2 * i - 1] * S, pts[2 * i] * S
			if i > 1 then
				local px, pz = pts[2 * i - 3] * S, pts[2 * i - 2] * S
				local d = math.sqrt((x - px) ^ 2 + (z - pz) ^ 2)
				local k = math.ceil(d / MAXSEG)
				for s = 1, k - 1 do
					local t = s / k
					local xx, zz = px + (x - px) * t, pz + (z - pz) * t
					table.insert(P, Vector3.new(xx, Hs(xx, zz) + off - th / 2, zz))
				end
			end
			table.insert(P, Vector3.new(x, Hs(x, z) + off - th / 2, z))
		end
		for i = 1, #P - 1 do
			local a, b = P[i], P[i + 1]
			local len = (b - a).Magnitude
			if len > 0.05 then
				part("Part", Vector3.new(w, th, len), CFrame.lookAt((a + b) / 2, b), col, mat, f).CanCollide = false
			end
		end
		-- juntas redondas nos vértices (curvas, esquinas e mudanças de inclinação)
		-- o disco é horizontal: em ladeira ele é rebaixado pela inclinação para não sobressair do trecho inclinado
		for i = 1, #P do
			local x, z = P[i].X, P[i].Z
			local gx, gz = (Hs(x + 2, z) - Hs(x - 2, z)) / 4, (Hs(x, z + 2) - Hs(x, z - 2)) / 4
			local drop = 0.005 + w / 2 * math.sqrt(gx * gx + gz * gz)
			part("Part", Vector3.new(th - 0.01, w, w), CFrame.new(P[i] - Vector3.new(0, drop, 0)) * CFrame.Angles(0, 0, math.pi / 2), col, mat, f).Shape =
				Enum.PartType.Cylinder
		end
	end
end

---------------------------------------------------------------- árvores
local LEAF = { Color3.fromRGB(62, 104, 48), Color3.fromRGB(74, 116, 52), Color3.fromRGB(52, 90, 44) }
function M.trees(list)
	local f = folder("Trees")
	for i, t in list do
		local x, z = t[1] * S, t[2] * S
		local g = Hs(x, z)
		local h = (5 + (i * 37 % 5)) * S
		local m = Instance.new("Model")
		m.Name = "Arvore"
		m.ModelStreamingMode = Enum.ModelStreamingMode.Atomic
		part("Part", Vector3.new(h * 0.45 + 2, 0.35 * S, 0.35 * S), CFrame.new(x, g + h * 0.225 - 1, z) * CFrame.Angles(0, 0, math.pi / 2),
			Color3.fromRGB(96, 72, 52), Enum.Material.Wood, m).Shape = Enum.PartType.Cylinder
		local crown = part("Part", Vector3.new(1, 1, 1) * h * 0.7, CFrame.new(x, g + h * 0.68, z), LEAF[i % 3 + 1], Enum.Material.Grass, m)
		crown.Shape = Enum.PartType.Ball
		crown.CanCollide = false
		m.Parent = f
	end
end

-- espalha árvores dentro de um polígono (parques arborizados), evitando vias e prédios
function M.forest(poly, spacing, seed)
	local rng = Random.new(seed or 7)
	local b = bbox(poly)
	local list = {}
	local params = OverlapParams.new()
	params.FilterType = Enum.RaycastFilterType.Include
	params.FilterDescendantsInstances = { folder("Roads"), folder("Buildings") }
	for x = b[1], b[3], spacing do
		for z = b[2], b[4], spacing do
			local tx, tz = x + rng:NextNumber(-0.35, 0.35) * spacing, z + rng:NextNumber(-0.35, 0.35) * spacing
			if inPoly(poly, tx, tz) then
				local hits = workspace:GetPartBoundsInRadius(Vector3.new(tx * S, Hs(tx * S, tz * S), tz * S), 5, params)
				if #hits == 0 then table.insert(list, { tx, tz }) end
			end
		end
	end
	M.trees(list)
	return #list
end

---------------------------------------------------------------- prédios
-- paletas por estilo: 1 casa, 2 residencial alto, 3 comercial, 4 galpão, 0 outro
local PALETTE = {
	[0] = { Color3.fromRGB(214, 205, 190), Color3.fromRGB(196, 188, 176), Color3.fromRGB(225, 218, 204), Color3.fromRGB(176, 170, 163) },
	[1] = { Color3.fromRGB(232, 214, 176), Color3.fromRGB(224, 190, 160), Color3.fromRGB(240, 236, 224), Color3.fromRGB(198, 214, 200) },
	[2] = { Color3.fromRGB(222, 214, 200), Color3.fromRGB(196, 186, 172), Color3.fromRGB(236, 230, 218), Color3.fromRGB(205, 190, 170), Color3.fromRGB(170, 162, 154) },
	[3] = { Color3.fromRGB(150, 170, 186), Color3.fromRGB(120, 140, 160), Color3.fromRGB(190, 196, 200) },
	[4] = { Color3.fromRGB(176, 176, 172), Color3.fromRGB(160, 150, 136) },
}
local MAT = {
	[0] = Enum.Material.Concrete, [1] = Enum.Material.Plaster, [2] = Enum.Material.Plaster,
	[3] = Enum.Material.Glass, [4] = Enum.Material.Metal,
}

local function parseColor(s)
	if not s then return nil end
	local ok, c = pcall(Color3.fromHex, s)
	if ok then return c end
	local named = { white = "f2f2ee", grey = "9a9a9a", gray = "9a9a9a", red = "a84a3c", brown = "8a6248",
		yellow = "e8d27a", beige = "dccfae", black = "3a3a3a", blue = "5a7fa8", green = "6c8c5c", orange = "d08a50" }
	local hex = named[string.lower(s)]
	return hex and Color3.fromHex(hex) or nil
end

-- ear clipping de um polígono {x1,z1,x2,z2,...}; devolve lista de triângulos {i,j,k}
local function triangulate(flat)
	local n = #flat // 2
	local X, Z = {}, {}
	for i = 1, n do X[i], Z[i] = flat[2 * i - 1], flat[2 * i] end
	local area = 0
	for i = 1, n do
		local j = i % n + 1
		area += X[i] * Z[j] - X[j] * Z[i]
	end
	local idx = {}
	for i = 1, n do idx[i] = i end
	local sgn = area > 0 and 1 or -1
	local function cross(a, b, c)
		return ((X[b] - X[a]) * (Z[c] - Z[a]) - (Z[b] - Z[a]) * (X[c] - X[a])) * sgn
	end
	local function inTri(p, a, b, c)
		return cross(a, b, p) > 0 and cross(b, c, p) > 0 and cross(c, a, p) > 0
	end
	local tris, guard = {}, 0
	while #idx > 3 and guard < 5000 do
		guard += 1
		local m, cut = #idx, false
		for i = 1, m do
			local a, b, c = idx[(i - 2) % m + 1], idx[i], idx[i % m + 1]
			if cross(a, b, c) > 1e-6 then
				local ok = true
				for _, p in idx do
					if p ~= a and p ~= b and p ~= c and inTri(p, a, b, c) then ok = false break end
				end
				if ok then
					table.insert(tris, { a, b, c })
					table.remove(idx, i)
					cut = true
					break
				end
			end
		end
		if not cut then table.remove(idx, 1) end -- polígono degenerado: descarta um vértice
	end
	if #idx == 3 then table.insert(tris, { idx[1], idx[2], idx[3] }) end
	return tris, X, Z, area
end

-- triângulo 3D feito de duas WedgeParts
local function tri(a, b, c, color, mat, parent, th)
	th = th or 0.4
	local ab, ac, bc = b - a, c - a, c - b
	local abd, acd, bcd = ab:Dot(ab), ac:Dot(ac), bc:Dot(bc)
	if abd > acd and abd > bcd then
		c, a = a, c
	elseif acd > bcd and acd > abd then
		a, b = b, a
	end
	ab, ac, bc = b - a, c - a, c - b
	if ac:Cross(ab).Magnitude < 1e-4 then return end
	local right = ac:Cross(ab).Unit
	local up = bc:Cross(right).Unit
	local back = bc.Unit
	local h = math.abs(ab:Dot(up))
	if h < 0.05 then return end
	local d1, d2 = math.abs(ab:Dot(back)), math.abs(ac:Dot(back))
	if d1 > 0.05 then
		part("WedgePart", Vector3.new(th, h, d1), CFrame.fromMatrix((a + b) / 2, right, up, back), color, mat, parent)
	end
	if d2 > 0.05 then
		part("WedgePart", Vector3.new(th, h, d2), CFrame.fromMatrix((a + c) / 2, -right, up, -back), color, mat, parent)
	end
end

-- texturas de janela (ids definidos por M.setWindowTextures)
local WIN = {}
function M.setWindowTextures(ids)
	WIN = ids
	getRoot():SetAttribute("WindowTextures", HttpService:JSONEncode(ids))
end
local function winIds()
	if next(WIN) then return WIN end
	local s = getRoot():GetAttribute("WindowTextures")
	if s then WIN = HttpService:JSONDecode(s) end
	return WIN
end

local FLOOR = 3 * S -- pé-direito (studs)
local BAY = 3.4 * S -- largura de um módulo de janela (studs)
local function addWindows(wall, outward, kind, hh, len, color)
	local id = winIds()[kind]
	if not id or len < BAY * 0.8 or hh < FLOOR * 1.5 then return end
	local t = Instance.new("Texture")
	t.Texture = id
	t.Face = outward:Dot(wall.CFrame.RightVector) > 0 and Enum.NormalId.Right or Enum.NormalId.Left
	-- número inteiro de módulos na largura da parede: janelas não cortadas nas quinas
	t.StudsPerTileU = len / math.max(1, math.floor(len / BAY + 0.5))
	t.StudsPerTileV = FLOOR
	t.OffsetStudsV = FLOOR - (hh % FLOOR) -- andares alinhados pela base
	t.Color3 = color
	t.Parent = wall
end

-- {altura, altura_base, estilo, cor, cor_telhado, semente, {x1,z1,...}}
function M.buildings(list)
	local f = folder("Buildings")
	for _, b in list do
		local h, minH, st, seed, pts = b[1], b[2], b[3], b[6], b[7]
		-- escritório baixo: concreto em vez de pele de vidro
		if st == 3 and h < 12 then st = 0 end
		local pal = PALETTE[st]
		local wallCol = parseColor(b[4]) or pal[seed % #pal + 1]
		local mat = MAT[st]
		if st == 1 and seed % 3 == 0 then mat = Enum.Material.Brick wallCol = Color3.fromRGB(170, 96, 72) end
		local roofCol = parseColor(b[5]) or (st == 1 and Color3.fromRGB(150, 82, 60) or wallCol:Lerp(Color3.new(0.45, 0.45, 0.45), 0.5))
		local n = #pts // 2
		-- chão sob o prédio: base na média; parede desce até o ponto mais baixo (sem vão em terreno inclinado)
		local gsum, gmin = 0, math.huge
		for i = 1, n do
			local g = Hm(pts[2 * i - 1], pts[2 * i])
			gsum += g
			gmin = math.min(gmin, g)
		end
		local gavg = gsum / n
		local y1 = (gavg + h) * S
		local y0 = minH > 0 and (gavg + minH) * S or (gmin - 0.5) * S
		local hh = y1 - y0
		local m = Instance.new("Model")
		m.Name = "Predio"
		m.ModelStreamingMode = Enum.ModelStreamingMode.Atomic
		local _, _, _, area = triangulate(pts)
		local kind = (st == 3 and "glass") or (st ~= 1 and h >= 7 and "punched") or nil
		local winCol = st == 3 and Color3.new(1, 1, 1) or wallCol:Lerp(Color3.new(1, 1, 1), 0.3)
		local th = 0.6
		for i = 1, n do
			local j = i % n + 1
			local a = Vector3.new(pts[2 * i - 1] * S, 0, pts[2 * i] * S)
			local c = Vector3.new(pts[2 * j - 1] * S, 0, pts[2 * j] * S)
			local len = (c - a).Magnitude
			if len > 0.05 then
				local mid = (a + c) / 2 + Vector3.new(0, y0 + hh / 2, 0)
				local wall = part("Part", Vector3.new(th, hh, len + th), CFrame.lookAt(mid, mid + (c - a)), wallCol, mat, m)
				if kind then
					local d = (c - a).Unit
					-- normal externa: depende do sentido do anel (área com sinal)
					local outward = area > 0 and Vector3.new(-d.Z, 0, d.X) or Vector3.new(d.Z, 0, -d.X)
					addWindows(wall, outward, kind, minH > 0 and hh or hh - (gavg - gmin) * S, len, winCol)
				end
			end
		end
		local tris, X, Z = triangulate(pts)
		local roofMat = st == 1 and Enum.Material.Slate or Enum.Material.Concrete
		for _, t in tris do
			tri(Vector3.new(X[t[1]] * S, y1, Z[t[1]] * S), Vector3.new(X[t[2]] * S, y1, Z[t[2]] * S),
				Vector3.new(X[t[3]] * S, y1, Z[t[3]] * S), roofCol, roofMat, m, 0.6)
		end
		m.Parent = f
	end
end

---------------------------------------------------------------- cena
function M.clear()
	local r = workspace:FindFirstChild("OSM_Area")
	if r then r:Destroy() end
	workspace.Terrain:Clear()
	G = nil
	WIN = {}
end

function M.spawn()
	local sp = workspace:FindFirstChildOfClass("SpawnLocation") or Instance.new("SpawnLocation")
	sp.Anchored = true
	sp.Size = Vector3.new(6, 0.4, 6)
	sp.CFrame = CFrame.new(0, Hs(0, 0) + 1, 0)
	sp.Transparency = 1
	sp.CanCollide = true
	sp.Neutral = true
	sp.Parent = workspace
	local d = sp:FindFirstChildOfClass("Decal")
	if d then d:Destroy() end
end

function M.streaming()
	workspace.StreamingEnabled = true
	pcall(function() workspace.StreamingIntegrityMode = Enum.StreamingIntegrityMode.PauseOutsideLoadedArea end)
	workspace.StreamingMinRadius = 256
	workspace.StreamingTargetRadius = 1600
end

function M.lighting()
	local L = game:GetService("Lighting")
	pcall(function() L.Technology = Enum.Technology.Future end)
	L.ClockTime = 16
	L.GeographicLatitude = -23.5
	L.Brightness = 3.2
	L.Ambient = Color3.fromRGB(70, 70, 75)
	L.OutdoorAmbient = Color3.fromRGB(135, 130, 125)
	L.ColorShift_Top = Color3.fromRGB(255, 236, 205)
	L.EnvironmentDiffuseScale = 0.6
	L.EnvironmentSpecularScale = 0.8
	L.ShadowSoftness = 0.15
	L.ExposureCompensation = 0
	L.GlobalShadows = true
	local a = L:FindFirstChildOfClass("Atmosphere") or Instance.new("Atmosphere")
	a.Density = 0.18
	a.Offset = 0.1
	a.Haze = 0.3
	a.Glare = 0.2
	a.Color = Color3.fromRGB(215, 215, 210)
	a.Decay = Color3.fromRGB(150, 140, 130)
	a.Parent = L
	if not L:FindFirstChildOfClass("BloomEffect") then
		local bl = Instance.new("BloomEffect") bl.Intensity = 0.4 bl.Threshold = 1.6 bl.Parent = L
	end
	local cc = L:FindFirstChildOfClass("ColorCorrectionEffect") or Instance.new("ColorCorrectionEffect")
	cc.Saturation = 0.08
	cc.Contrast = 0.12
	cc.Parent = L
end

-- crédito obrigatório da licença ODbL do OpenStreetMap, sempre visível no jogo
function M.attribution()
	local sg = game:GetService("StarterGui"):FindFirstChild("OSMCredit") or Instance.new("ScreenGui")
	sg.Name = "OSMCredit"
	sg.ResetOnSpawn = false
	sg:ClearAllChildren()
	local t = Instance.new("TextLabel")
	t.AnchorPoint = Vector2.new(1, 1)
	t.Position = UDim2.new(1, -6, 1, -4)
	t.Size = UDim2.fromOffset(260, 18)
	t.BackgroundTransparency = 0.5
	t.BackgroundColor3 = Color3.new(0, 0, 0)
	t.TextColor3 = Color3.new(1, 1, 1)
	t.TextSize = 13
	t.Font = Enum.Font.Gotham
	t.Text = "© OpenStreetMap contributors"
	t.Parent = sg
	sg.Parent = game:GetService("StarterGui")
end

return M
