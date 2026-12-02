import { Controller, INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { IsOptional, IsString } from 'class-validator';
import request from 'supertest';
import { Column, Entity, JoinColumn, JoinTable, ManyToMany, ManyToOne, OneToMany, PrimaryGeneratedColumn, Repository } from 'typeorm';

import { Crud } from '../lib/crud.decorator';
import { CrudService } from '../lib/crud.service';

/**
 * 여러 컬렉션 관계를 한 번의 JOIN으로 읽으면 행 수가 곱으로 불어난다.
 * show·update가 관계별 개별 쿼리('query')로 읽고, 결과는 그대로인지 확인한다.
 */
@Entity('rls_profiles')
class Profile {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    @IsString()
    name: string;

    @Column({ nullable: true })
    @IsString()
    @IsOptional()
    secret?: string;

    @ManyToMany('Tag', 'profiles')
    @JoinTable({ name: 'rls_profile_tags' })
    @IsOptional()
    tags?: Tag[];

    @OneToMany('Experience', 'profile', { cascade: ['insert', 'update'], orphanedRowAction: 'delete' })
    @IsOptional()
    experiences?: Experience[];

    @OneToMany('Project', 'profile', { cascade: ['insert', 'update'], orphanedRowAction: 'delete' })
    @IsOptional()
    projects?: Project[];
}

@Entity('rls_tags')
class Tag {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    label: string;

    @ManyToMany('Profile', 'tags')
    profiles?: Profile[];
}

@Entity('rls_experiences')
class Experience {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    @IsString()
    company: string;

    @Column({ type: 'uuid', nullable: true })
    profileId: string;

    @ManyToOne('Profile', 'experiences', { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'profileId' })
    profile: Profile;
}

@Entity('rls_projects')
class Project {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    @IsString()
    title: string;

    @Column({ type: 'uuid', nullable: true })
    profileId: string;

    @ManyToOne('Profile', 'projects', { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'profileId' })
    profile: Profile;
}

class ProfileService extends CrudService<Profile> {
    constructor(@InjectRepository(Profile) repository: Repository<Profile>) {
        super(repository);
    }
}

@Crud({
    entity: Profile,
    only: ['index', 'show', 'update'],
    allowedParams: ['name', 'experiences', 'projects'],
    routes: {
        index: {
            allowedIncludes: ['tags', 'experiences', 'projects'],
            exclude: ['secret'],
        },
        show: {
            allowedIncludes: ['tags', 'experiences', 'projects'],
            exclude: ['secret'],
        },
    },
})
@Controller('rls-profiles')
class ProfileController {
    constructor(public readonly crudService: ProfileService) {}
}

describe('relation load strategy', () => {
    let app: INestApplication;
    let service: ProfileService;
    let tags: Repository<Tag>;

    beforeAll(async () => {
        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [
                TypeOrmModule.forRoot({
                    type: 'sqlite',
                    database: ':memory:',
                    entities: [Profile, Tag, Experience, Project],
                    synchronize: true,
                }),
                TypeOrmModule.forFeature([Profile, Tag, Experience, Project]),
            ],
            controllers: [ProfileController],
            providers: [ProfileService],
        }).compile();

        app = moduleFixture.createNestApplication();
        await app.init();
        service = moduleFixture.get(ProfileService);
        tags = moduleFixture.get('TagRepository');
    });

    afterAll(async () => {
        await app.close();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const seed = async () => {
        const [a, b] = await tags.save([{ label: 'a' }, { label: 'b' }]);
        return service.repository.save({
            name: 'profile',
            secret: 'hidden',
            tags: [a, b],
            experiences: [{ company: 'c1' }, { company: 'c2' }, { company: 'c3' }],
            projects: [{ title: 'p1' }, { title: 'p2' }, { title: 'p3' }, { title: 'p4' }],
        } as any);
    };

    it('show loads every collection per query and returns each row once', async () => {
        const profile = await seed();
        const findOne = jest.spyOn(service.repository, 'findOne');

        const response = await request(app.getHttpServer())
            .get(`/rls-profiles/${profile.id}?include=tags,experiences,projects`)
            .expect(200);

        expect(findOne).toHaveBeenCalledWith(expect.objectContaining({ relationLoadStrategy: 'query' }));
        const body = response.body.data ?? response.body;
        expect(body.secret).toBeUndefined();
        expect(body.tags).toHaveLength(2);
        expect(body.experiences.map((row: Experience) => row.company).sort()).toEqual(['c1', 'c2', 'c3']);
        expect(body.projects.map((row: Project) => row.title).sort()).toEqual(['p1', 'p2', 'p3', 'p4']);
    });

    it('show still uses query strategy and omits primary key from response when selectColumns excludes id', async () => {
        const profile = await seed();
        const findOne = jest.spyOn(service.repository, 'findOne');

        const response = await service.handleShow({
            params: { id: profile.id },
            selectColumns: ['name'],
            relations: ['tags', 'experiences', 'projects'],
            softDeleted: false,
        } as any);

        expect(findOne).toHaveBeenCalledWith(
            expect.objectContaining({
                select: expect.arrayContaining(['name', 'id']),
                relationLoadStrategy: 'query',
            }),
        );
        const body = (response as any).data ?? response;
        expect(body.id).toBeUndefined();
        expect(body.name).toBe('profile');
        expect(body.tags).toHaveLength(2);
        expect(body.experiences).toHaveLength(3);
        expect(body.projects).toHaveLength(4);
    });

    it('index loads every collection per query', async () => {
        await seed();
        const find = jest.spyOn(service.repository, 'find');

        const response = await request(app.getHttpServer())
            .get('/rls-profiles?include=tags,experiences,projects')
            .expect(200);

        expect(find).toHaveBeenCalledWith(expect.objectContaining({ relationLoadStrategy: 'query' }));
        const rows = response.body.data ?? response.body;
        expect(rows.length).toBeGreaterThan(0);
        expect(rows[0].secret).toBeUndefined();
        expect(rows[0].tags).toHaveLength(2);
        expect(rows[0].experiences).toHaveLength(3);
        expect(rows[0].projects).toHaveLength(4);
    });

    it('update loads collections per query and still removes orphaned rows', async () => {
        const profile = await seed();
        const findOne = jest.spyOn(service.repository, 'findOne');

        await request(app.getHttpServer())
            .patch(`/rls-profiles/${profile.id}`)
            .send({ name: 'renamed', experiences: [{ company: 'only' }] })
            .expect(200);

        expect(findOne).toHaveBeenCalledWith(expect.objectContaining({ relationLoadStrategy: 'query' }));
        const saved = await service.repository.findOne({
            where: { id: profile.id },
            relations: ['experiences', 'projects'],
            relationLoadStrategy: 'query',
        });
        expect(saved?.name).toBe('renamed');
        expect(saved?.experiences?.map((row) => row.company)).toEqual(['only']);
        expect(saved?.projects).toHaveLength(4);
    });
});
